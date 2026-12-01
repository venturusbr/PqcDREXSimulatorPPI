package br.org.venturus.drexsim.drex;

import java.util.List;
import org.web3j.protocol.core.methods.response.TransactionReceipt;

/**
 * An operation that had some of its transactions mined and then failed. The message says what was done and
 * what was not; the receipts are those of the mined transactions, in order. The error that stopped it is
 * attached as suppressed, not as the cause, so that callers that show the root cause's message show this one.
 */
public final class PartlyDone extends IllegalStateException {

  private final transient List<TransactionReceipt> receipts;

  public PartlyDone(String message, List<TransactionReceipt> receipts, Throwable stoppedBy) {
    super(message);
    this.receipts = List.copyOf(receipts);
    addSuppressed(stoppedBy);
  }

  /** The receipts of the transactions mined before it failed, in order. */
  public List<TransactionReceipt> receipts() {
    return receipts;
  }
}
