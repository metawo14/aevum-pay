// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Script.sol";
import "../src/AevumPay.sol";

/// @notice Deploy AevumPay to Aevum Testnet (chain 44005).
///         Usage:
///           forge script script/Deploy.s.sol --rpc-url aevum --legacy --broadcast
///           (private key via --private-key $AEVUM_DEPLOYER_KEY or --account)
contract Deploy is Script {
    address constant TUSD8 = 0x456569838f1d43009A91ebA4263147Afd7233483;

    function run() external {
        vm.startBroadcast();
        AevumPay pay = new AevumPay(TUSD8);
        vm.stopBroadcast();
        console.log("AevumPay deployed at:", address(pay));
        console.log("token (tUSD8):", TUSD8);
        console.log("deployer:", msg.sender);
    }
}
