require("@nomicfoundation/hardhat-ethers");
require("@nomicfoundation/hardhat-chai-matchers");
// Local copy of X Layer mainnet at a fixed block. Nothing here can send a real transaction.
module.exports = {
  solidity: { version: "0.8.26", settings: { optimizer: { enabled: true, runs: 200 }, evmVersion: "cancun", viaIR: true } },
  networks: {
    hardhat: {
      chainId: 196,
      chains: { 196: { hardforkHistory: { cancun: 0 } } },
      forking: { url: process.env.XLAYER_RPC || "https://rpc.xlayer.tech", blockNumber: 79850000 },
    },
    local: { url: "http://127.0.0.1:8545", chainId: 196 },
  },
  mocha: { timeout: 170000 },
};
