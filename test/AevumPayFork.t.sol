// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import "../src/AevumPay.sol";

interface IERC20Mini {
    function name() external view returns (string memory);
    function decimals() external view returns (uint8);
    function balanceOf(address) external view returns (uint256);
    function approve(address, uint256) external returns (bool);
    function transferFrom(address, address, uint256) external returns (bool);
    function receiveWithAuthorization(
        address, address, uint256, uint256, uint256, bytes32, uint8, bytes32, bytes32
    ) external;
}

/// @notice Fork tests against the REAL tUSD8 on Aevum Testnet.
///         Run: forge test --fork-url https://rpc-test.qday.info --match-contract AevumPayForkTest
contract AevumPayForkTest is Test {
    address constant TUSD8 = 0x456569838f1d43009A91ebA4263147Afd7233483;

    AevumPay public pay;

    uint256 constant BUYER_KEY = 0xB0B;
    address buyer = vm.addr(BUYER_KEY);
    address merchant = address(0x1111111111111111111111111111111111111111);

    bytes32 constant INVOICE_ID = keccak256("fork-invoice-001");
    uint256 constant AMOUNT = 10_000_000; // 10 tUSD8 (6 decimals)

    function setUp() public {
        pay = new AevumPay(TUSD8);
        deal(TUSD8, buyer, 100_000_000); // 100 tUSD8
        deal(buyer, 1 ether); // gas money on the fork
    }

    function testRealTokenMeta() public view {
        assertEq(IERC20Mini(TUSD8).name(), "tUSD8");
        assertEq(IERC20Mini(TUSD8).decimals(), 6);
        assertEq(IERC20Mini(TUSD8).balanceOf(buyer), 100_000_000);
    }

    function testPayRealToken() public {
        vm.prank(merchant);
        pay.createInvoice(INVOICE_ID, AMOUNT, 0, "Fork test invoice");
        vm.prank(buyer);
        IERC20Mini(TUSD8).approve(address(pay), AMOUNT);
        vm.prank(buyer);
        pay.payInvoice(INVOICE_ID);
        assertEq(IERC20Mini(TUSD8).balanceOf(merchant), AMOUNT);
        (bool paid, uint256 amount) = pay.paymentOf(INVOICE_ID);
        assertTrue(paid);
        assertEq(amount, AMOUNT);
    }

    function testGaslessRealToken() public {
        vm.prank(merchant);
        pay.createInvoice(INVOICE_ID, AMOUNT, 0, "Fork gasless invoice");
        uint256 validAfter = 0;
        uint256 validBefore = block.timestamp + 1 hours;
        bytes32 digest = keccak256(
            abi.encodePacked(
                "\x19\x01",
                _domainSeparator(),
                keccak256(
                    abi.encode(
                        keccak256(
                            "ReceiveWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)"
                        ),
                        buyer,
                        address(pay),
                        AMOUNT,
                        validAfter,
                        validBefore,
                        INVOICE_ID
                    )
                )
            )
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(BUYER_KEY, digest);
        // anyone can relay — the buyer pays no gas
        pay.payInvoiceGasless(INVOICE_ID, buyer, validAfter, validBefore, INVOICE_ID, v, r, s);
        assertEq(IERC20Mini(TUSD8).balanceOf(merchant), AMOUNT);
        (bool paid,) = pay.paymentOf(INVOICE_ID);
        assertTrue(paid);
    }

    function _domainSeparator() internal view returns (bytes32) {
        // Prefer the on-chain value; fall back to the documented domain
        // (name "tUSD8", version "2", chain 44005).
        (bool ok, bytes memory ret) = TUSD8.staticcall(abi.encodeWithSignature("DOMAIN_SEPARATOR()"));
        if (ok && ret.length == 32) return abi.decode(ret, (bytes32));
        return keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256(bytes("tUSD8")),
                keccak256(bytes("2")),
                block.chainid,
                TUSD8
            )
        );
    }
}
