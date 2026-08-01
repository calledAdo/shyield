export function errorMessage(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  if (/User rejected|denied transaction|rejected the request/i.test(error.message)) {
    return "The wallet request was declined.";
  }
  if (/proposal expired|modal closed|connection request reset/i.test(error.message)) {
    return "Wallet connection was cancelled.";
  }
  if (/wallet_switchEthereumChain|unsupported chain|chain.*not supported/i.test(error.message)) {
    return "This wallet must support Ethereum Sepolia to use the credit desk.";
  }
  if (/insufficient funds/i.test(error.message)) return "Not enough Sepolia ETH for this transaction.";
  return error.message.split("\n")[0];
}
