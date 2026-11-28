// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import "../src/AevumPay.sol";
import "./MockUSD8.sol";

contract AevumPayTest is Test {
    AevumPay public pay;
    MockUSD8 public token;

    uint256 constant BUYER_KEY = 0xB0B;
    uint256 constant RELAYER_KEY = 0xBE17;
    address buyer = vm.addr(BUYER_KEY);
    address relayer = vm.addr(RELAYER_KEY);
    address merchant = address(0x1111111111111111111111111111111111111111);

    bytes32 constant INVOICE_ID = keccak256("invoice-001");
    uint256 constant AMOUNT = 25_000_000; // 25 tUSD8 (6 decimals)

    event InvoiceCreated(
        bytes32 indexed invoiceId, address indexed merchant, uint256 amount, uint256 dueAt, string description
    );
    event InvoicePaid(
        bytes32 indexed invoiceId, address indexed payer, address indexed merchant, uint256 amount
    );

    function setUp() public {
        token = new MockUSD8();
        pay = new AevumPay(address(token));
        token.mint(buyer, 1_000_000_000); // 1,000 tUSD8
        token.mint(merchant, 0);
    }

    function _create() internal {
        vm.prank(merchant);
        pay.createInvoice(INVOICE_ID, AMOUNT, block.timestamp + 7 days, "Web design - landing page");
    }

    // ---- create ----

    function testCreateInvoice() public {
        vm.expectEmit(true, true, false, true, address(pay));
        emit InvoiceCreated(INVOICE_ID, merchant, AMOUNT, block.timestamp + 7 days, "Web design - landing page");
        _create();
        AevumPay.Invoice memory inv = pay.invoiceOf(INVOICE_ID);
        assertEq(inv.merchant, merchant);
        assertEq(inv.amount, AMOUNT);
        assertEq(inv.description, "Web design - landing page");
        assertFalse(inv.paid);
        assertFalse(inv.cancelled);
    }

    function testCreateDuplicateReverts() public {
        _create();
        vm.prank(merchant);
        vm.expectRevert(AevumPay.InvoiceExists.selector);
        pay.createInvoice(INVOICE_ID, AMOUNT, 0, "again");
    }

    function testCreateZeroAmountReverts() public {
        vm.prank(merchant);
        vm.expectRevert(AevumPay.ZeroAmount.selector);
        pay.createInvoice(INVOICE_ID, 0, 0, "free?");
    }

    function testCreateEmptyDescriptionReverts() public {
        vm.prank(merchant);
        vm.expectRevert(AevumPay.EmptyDescription.selector);
        pay.createInvoice(INVOICE_ID, AMOUNT, 0, "");
    }

    // ---- standard pay ----

    function testPayInvoice() public {
        _create();
        vm.prank(buyer);
        token.approve(address(pay), AMOUNT);
        vm.expectEmit(true, true, true, true, address(pay));
        emit InvoicePaid(INVOICE_ID, buyer, merchant, AMOUNT);
        vm.prank(buyer);
        pay.payInvoice(INVOICE_ID);
        assertEq(token.balanceOf(merchant), AMOUNT);
        assertEq(token.balanceOf(buyer), 1_000_000_000 - AMOUNT);
        (bool paid, uint256 amount) = pay.paymentOf(INVOICE_ID);
        assertTrue(paid);
        assertEq(amount, AMOUNT);
    }

    function testPayWithoutApprovalReverts() public {
        _create();
        vm.prank(buyer);
        vm.expectRevert("allowance");
        pay.payInvoice(INVOICE_ID);
        (bool paid,) = pay.paymentOf(INVOICE_ID);
        assertFalse(paid);
    }

    function testPayWithTooLittleApprovalReverts() public {
        _create();
        vm.prank(buyer);
        token.approve(address(pay), AMOUNT - 1); // underpayment is impossible
        vm.prank(buyer);
        vm.expectRevert("allowance");
        pay.payInvoice(INVOICE_ID);
        (bool paid,) = pay.paymentOf(INVOICE_ID);
        assertFalse(paid);
    }

    function testPayTwiceReverts() public {
        _create();
        vm.prank(buyer);
        token.approve(address(pay), AMOUNT * 2);
        vm.prank(buyer);
        pay.payInvoice(INVOICE_ID);
        vm.prank(buyer);
        vm.expectRevert(AevumPay.InvoiceAlreadyPaid.selector);
        pay.payInvoice(INVOICE_ID);
    }

    function testPayUnknownInvoiceReverts() public {
        vm.prank(buyer);
        vm.expectRevert(AevumPay.InvoiceNotFound.selector);
        pay.payInvoice(keccak256("nope"));
    }

    function testPayExpiredReverts() public {
        _create();
        vm.warp(block.timestamp + 8 days);
        vm.prank(buyer);
        token.approve(address(pay), AMOUNT);
        vm.prank(buyer);
        vm.expectRevert(AevumPay.InvoiceExpired.selector);
        pay.payInvoice(INVOICE_ID);
    }

    // ---- cancel ----

    function testCancelInvoice() public {
        _create();
        vm.prank(merchant);
        pay.cancelInvoice(INVOICE_ID);
        vm.prank(buyer);
        token.approve(address(pay), AMOUNT);
        vm.prank(buyer);
        vm.expectRevert(AevumPay.InvoiceIsCancelled.selector);
        pay.payInvoice(INVOICE_ID);
    }

    function testCancelByNonMerchantReverts() public {
        _create();
        vm.prank(buyer);
        vm.expectRevert(AevumPay.NotMerchant.selector);
        pay.cancelInvoice(INVOICE_ID);
    }

    function testCancelPaidReverts() public {
        _create();
        vm.prank(buyer);
        token.approve(address(pay), AMOUNT);
        vm.prank(buyer);
        pay.payInvoice(INVOICE_ID);
        vm.prank(merchant);
        vm.expectRevert(AevumPay.InvoiceAlreadyPaid.selector);
        pay.cancelInvoice(INVOICE_ID);
    }

    // ---- gasless (EIP-3009) ----

    function _signReceiveAuth(uint256 validAfter, uint256 validBefore, bytes32 nonce)
        internal
        view
        returns (uint8 v, bytes32 r, bytes32 s)
    {
        bytes32 digest = keccak256(
            abi.encodePacked(
                "\x19\x01",
                token.DOMAIN_SEPARATOR(),
                keccak256(
                    abi.encode(
                        token.RECEIVE_WITH_AUTHORIZATION_TYPEHASH(),
                        buyer,
                        address(pay),
                        AMOUNT,
                        validAfter,
                        validBefore,
                        nonce
                    )
                )
            )
        );
        (v, r, s) = vm.sign(BUYER_KEY, digest);
    }

    function testPayGasless() public {
        _create();
        uint256 validAfter = 0;
        uint256 validBefore = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _signReceiveAuth(validAfter, validBefore, INVOICE_ID);
        vm.expectEmit(true, true, true, true, address(pay));
        emit InvoicePaid(INVOICE_ID, buyer, merchant, AMOUNT);
        vm.prank(relayer); // anyone can relay; buyer pays no gas
        pay.payInvoiceGasless(INVOICE_ID, buyer, validAfter, validBefore, INVOICE_ID, v, r, s);
        assertEq(token.balanceOf(merchant), AMOUNT);
        assertEq(token.balanceOf(buyer), 1_000_000_000 - AMOUNT);
        (bool paid,) = pay.paymentOf(INVOICE_ID);
        assertTrue(paid);
    }

    function testGaslessWrongNonceReverts() public {
        _create();
        (uint8 v, bytes32 r, bytes32 s) = _signReceiveAuth(0, block.timestamp + 1 hours, keccak256("other"));
        vm.prank(relayer);
        vm.expectRevert(AevumPay.BadNonce.selector);
        pay.payInvoiceGasless(INVOICE_ID, buyer, 0, block.timestamp + 1 hours, keccak256("other"), v, r, s);
    }

    function testGaslessReplayReverts() public {
        _create();
        (uint8 v, bytes32 r, bytes32 s) = _signReceiveAuth(0, block.timestamp + 1 hours, INVOICE_ID);
        vm.prank(relayer);
        pay.payInvoiceGasless(INVOICE_ID, buyer, 0, block.timestamp + 1 hours, INVOICE_ID, v, r, s);
        // second invoice, same signature must fail: authorization already used
        bytes32 id2 = keccak256("invoice-002");
        vm.prank(merchant);
        pay.createInvoice(id2, AMOUNT, 0, "second");
        vm.prank(relayer);
        vm.expectRevert(AevumPay.BadNonce.selector); // nonce is bound to invoice-001
        pay.payInvoiceGasless(id2, buyer, 0, block.timestamp + 1 hours, INVOICE_ID, v, r, s);
    }

    // ---- payee directory ----

    function testPayeeDirectory() public {
        vm.prank(merchant);
        pay.registerPayee("warung-kopi");
        assertEq(pay.payeeOf("warung-kopi"), merchant);
        // same holder can re-register
        vm.prank(merchant);
        pay.registerPayee("warung-kopi");
        // someone else cannot take the name
        vm.prank(buyer);
        vm.expectRevert(AevumPay.NameTaken.selector);
        pay.registerPayee("warung-kopi");
        // only the holder can remove it
        vm.prank(buyer);
        vm.expectRevert(AevumPay.NameNotFound.selector);
        pay.removePayee("warung-kopi");
        vm.prank(merchant);
        pay.removePayee("warung-kopi");
        assertEq(pay.payeeOf("warung-kopi"), address(0));
    }

    function testPayeeEmptyNameReverts() public {
        vm.prank(merchant);
        vm.expectRevert(AevumPay.NameEmpty.selector);
        pay.registerPayee("");
    }

    // ---- views ----

    function testMerchantInvoices() public {
        _create();
        bytes32 id2 = keccak256("invoice-002");
        vm.prank(merchant);
        pay.createInvoice(id2, 1_000_000, 0, "second");
        bytes32[] memory ids = pay.merchantInvoices(merchant);
        assertEq(ids.length, 2);
        assertEq(ids[0], INVOICE_ID);
        assertEq(ids[1], id2);
    }
}
