// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title AevumPay — invoice payments in tUSD8 on Aevum Testnet
/// @author metawo (github.com/metawo14/aevum-pay)
/// @notice One complete stablecoin payment flow:
///         1. A merchant creates an invoice (id, amount, due date, description).
///         2. Anyone pays it in tUSD8 — standard (approve + pay) or gasless
///            (EIP-3009 signed authorization, relayed by anyone).
///         3. The `InvoicePaid` event is the on-chain receipt.
///         The invoice amount lives on-chain, so `pay` can never underpay:
///         the contract pulls exactly the invoiced amount. A payee directory
///         lets buyers confirm who they are paying before they sign
///         (Confirmation of Payee).
/// @dev tUSD8 is USDC-style: EIP-2612 permit + EIP-3009 signed transfers.
///      EIP-712 domain: name "tUSD8", version "2".
interface ITUSD8 {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
    function allowance(address owner, address spender) external view returns (uint256);
    function receiveWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external;
    function authorizationState(address authorizer, bytes32 nonce) external view returns (bool);
}

contract AevumPay {
    ITUSD8 public immutable token;
    address public owner;

    struct Invoice {
        address merchant;
        uint256 amount; // tUSD8, 6 decimals
        uint256 dueAt; // unix seconds, 0 = no expiry
        bool paid;
        bool cancelled;
        string description;
    }

    mapping(bytes32 => Invoice) private _invoices;
    mapping(address => bytes32[]) private _merchantInvoices;
    mapping(string => address) private _payees;

    event InvoiceCreated(
        bytes32 indexed invoiceId, address indexed merchant, uint256 amount, uint256 dueAt, string description
    );
    event InvoicePaid(
        bytes32 indexed invoiceId, address indexed payer, address indexed merchant, uint256 amount
    );
    event InvoiceCancelled(bytes32 indexed invoiceId, address indexed merchant);
    event PayeeRegistered(string name, address indexed account);
    event PayeeRemoved(string name, address indexed account);

    error ZeroAmount();
    error EmptyDescription();
    error InvoiceExists();
    error InvoiceNotFound();
    error InvoiceAlreadyPaid();
    error InvoiceIsCancelled();
    error InvoiceExpired();
    error NotMerchant();
    error NameEmpty();
    error NameTaken();
    error NameNotFound();
    error BadNonce();
    error TransferFailed();

    constructor(address token_) {
        token = ITUSD8(token_);
        owner = msg.sender;
    }

    /// @notice Create an invoice. `invoiceId` should be an unguessable random
    ///         bytes32 chosen by the merchant (e.g. keccak256 of a secret).
    function createInvoice(bytes32 invoiceId, uint256 amount, uint256 dueAt, string calldata description)
        external
    {
        if (amount == 0) revert ZeroAmount();
        if (bytes(description).length == 0) revert EmptyDescription();
        if (_invoices[invoiceId].merchant != address(0)) revert InvoiceExists();

        _invoices[invoiceId] =
            Invoice({merchant: msg.sender, amount: amount, dueAt: dueAt, paid: false, cancelled: false, description: description});
        _merchantInvoices[msg.sender].push(invoiceId);

        emit InvoiceCreated(invoiceId, msg.sender, amount, dueAt, description);
    }

    /// @notice Pay an invoice in full. Caller must have approved this contract
    ///         for at least the invoice amount first. Pulls exactly the
    ///         invoiced amount — no underpayment possible.
    function payInvoice(bytes32 invoiceId) external {
        Invoice storage inv = _loadPayable(invoiceId);
        inv.paid = true;
        if (!token.transferFrom(msg.sender, inv.merchant, inv.amount)) revert TransferFailed();
        emit InvoicePaid(invoiceId, msg.sender, inv.merchant, inv.amount);
    }

    /// @notice Gasless payment: the payer signed an EIP-3009
    ///         `ReceiveWithAuthorization` off-chain; anyone (a relayer) submits
    ///         it. The authorization recipient is this contract, so the
    ///         signature cannot be front-run into a plain transfer.
    ///         The EIP-3009 nonce MUST equal the invoiceId, binding the
    ///         signature to this one invoice.
    function payInvoiceGasless(
        bytes32 invoiceId,
        address payer,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external {
        if (nonce != invoiceId) revert BadNonce();
        Invoice storage inv = _loadPayable(invoiceId);
        inv.paid = true;
        token.receiveWithAuthorization(payer, address(this), inv.amount, validAfter, validBefore, nonce, v, r, s);
        if (!token.transfer(inv.merchant, inv.amount)) revert TransferFailed();
        emit InvoicePaid(invoiceId, payer, inv.merchant, inv.amount);
    }

    /// @notice Cancel an unpaid invoice. Only its merchant can cancel.
    function cancelInvoice(bytes32 invoiceId) external {
        Invoice storage inv = _invoices[invoiceId];
        if (inv.merchant == address(0)) revert InvoiceNotFound();
        if (inv.merchant != msg.sender) revert NotMerchant();
        if (inv.paid) revert InvoiceAlreadyPaid();
        if (inv.cancelled) revert InvoiceIsCancelled();
        inv.cancelled = true;
        emit InvoiceCancelled(invoiceId, msg.sender);
    }

    /// @notice Claim a human-readable payee name for your address.
    ///         A name can only be re-claimed by its current holder.
    function registerPayee(string calldata name) external {
        if (bytes(name).length == 0) revert NameEmpty();
        address current = _payees[name];
        if (current != address(0) && current != msg.sender) revert NameTaken();
        _payees[name] = msg.sender;
        emit PayeeRegistered(name, msg.sender);
    }

    /// @notice Release a payee name you hold.
    function removePayee(string calldata name) external {
        if (_payees[name] != msg.sender) revert NameNotFound();
        delete _payees[name];
        emit PayeeRemoved(name, msg.sender);
    }

    /// @notice Who a payee name points to (address(0) = unregistered).
    function payeeOf(string calldata name) external view returns (address) {
        return _payees[name];
    }

    /// @notice Full invoice details.
    function invoiceOf(bytes32 invoiceId) external view returns (Invoice memory) {
        return _invoices[invoiceId];
    }

    /// @notice (paid, amount) for an invoice — the receipt check.
    function paymentOf(bytes32 invoiceId) external view returns (bool paid, uint256 amount) {
        Invoice storage inv = _invoices[invoiceId];
        return (inv.paid, inv.amount);
    }

    /// @notice All invoice ids created by a merchant.
    function merchantInvoices(address merchant) external view returns (bytes32[] memory) {
        return _merchantInvoices[merchant];
    }

    function _loadPayable(bytes32 invoiceId) internal view returns (Invoice storage inv) {
        inv = _invoices[invoiceId];
        if (inv.merchant == address(0)) revert InvoiceNotFound();
        if (inv.paid) revert InvoiceAlreadyPaid();
        if (inv.cancelled) revert InvoiceIsCancelled();
        if (inv.dueAt != 0 && block.timestamp > inv.dueAt) revert InvoiceExpired();
    }
}
