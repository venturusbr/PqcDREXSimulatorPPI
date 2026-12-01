package br.org.venturus.drexsim.drex;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import br.org.venturus.drexsim.drex.DrexClient.Requested;
import br.org.venturus.drexsim.drex.DrexClient.SwapProposal;
import java.math.BigInteger;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** Which two-step payments and key requests are still open, worked out from what the contracts keep. */
class ProposalsTest {

  private static final String BANK_A = "0xaaaa000000000000000000000000000000000001";
  private static final String BANK_B = "0xbbbb000000000000000000000000000000000002";
  private static final String BANK_C = "0xcccc000000000000000000000000000000000003";
  private static final byte[] KEY = DrexClient.clientKey(new BigInteger("12345678901"));
  private static final byte[] OTHER_KEY = DrexClient.clientKey(new BigInteger("23456789012"));

  private static Requested request(long id, byte[] key, String bank) {
    return new Requested(BigInteger.valueOf(id), key, bank, null);
  }

  private static List<Long> open(List<Requested> events, Map<byte[], String> owners) {
    return DrexClient.stillOpen(events, owners::get).stream().map(r -> r.id().longValueExact()).toList();
  }

  @Test
  void aRequestIsOpenUntilTheKeyBelongsToTheBankThatAsked() {
    Map<byte[], String> owners = new HashMap<>(Map.of(KEY, BANK_A));
    List<Requested> events = List.of(request(1, KEY, BANK_B), request(2, KEY, BANK_C));
    assertEquals(List.of(1L, 2L), open(events, owners), "both banks wait for bank A");
    owners.put(KEY, BANK_B);
    assertEquals(List.of(2L), open(events, owners), "bank B's was authorized; bank C's now waits for bank B");
  }

  @Test
  void aKeyThatMovedBackClosesTheRequestsMadeBeforeIt() {
    // Bank B took the key from bank A with request 1, and bank A took it back with request 2. The contract would
    // still accept request 1, which would move the key to bank B again.
    Map<byte[], String> owners = Map.of(KEY, BANK_A, OTHER_KEY, BANK_A);
    List<Requested> events = List.of(request(1, KEY, BANK_B), request(5, OTHER_KEY, BANK_B), request(2, KEY, BANK_A),
        request(3, KEY, BANK_C));
    assertEquals(List.of(5L, 3L), open(events, owners));
  }

  @Test
  void aLaterRequestWithTheSameIdReplacesTheEarlierOne() {
    // The contract's id is keccak256(bank, block time): two requests by a bank in one block share it.
    List<Requested> events = List.of(request(7, KEY, BANK_B), request(7, OTHER_KEY, BANK_B));
    List<Requested> open = DrexClient.stillOpen(events, k -> BANK_A);
    assertEquals(1, open.size());
    assertTrue(java.util.Arrays.equals(OTHER_KEY, open.get(0).key()));
  }

  private static SwapProposal payment(long id, String token, long amount, SwapProposal.Status status, long time) {
    return new SwapProposal(BigInteger.valueOf(id), token, "0xtoken-b", BANK_A, BANK_B, BigInteger.valueOf(amount),
        status, time);
  }

  @Test
  void theAllowanceNeededCoversThePendingPaymentsThatCanStillBeAccepted() {
    long now = 1_000_000;
    long week = DrexClient.PROPOSAL_LIFETIME_SECONDS;
    List<SwapProposal> proposals = List.of(
        payment(1, "0xtoken-a", 100, SwapProposal.Status.PENDING, now - 10),
        payment(2, "0xtoken-a", 200, SwapProposal.Status.EXECUTED, now - 10),
        payment(3, "0xtoken-a", 400, SwapProposal.Status.CANCELLED, now - 10),
        payment(4, "0xtoken-a", 800, SwapProposal.Status.PENDING, now - week),
        payment(5, "0xTOKEN-A", 1600, SwapProposal.Status.PENDING, now - week + 1),
        payment(6, "0xtoken-c", 3200, SwapProposal.Status.PENDING, now - 10));
    assertEquals(BigInteger.valueOf(1700), DrexClient.pendingAmount(proposals, now, BANK_A, "0xtoken-a"));
    assertEquals(BigInteger.ZERO, DrexClient.pendingAmount(proposals, now, BANK_C, "0xtoken-a"));
  }

  @Test
  void aProposalExpiresSevenDaysAfterItWasMade() {
    SwapProposal p = payment(1, "0xtoken-a", 1, SwapProposal.Status.PENDING, 1_000);
    // SwapTwoSteps accepts while timestamp + 7 days > block.timestamp.
    assertFalse(p.expiredAt(1_000 + DrexClient.PROPOSAL_LIFETIME_SECONDS - 1));
    assertTrue(p.expiredAt(1_000 + DrexClient.PROPOSAL_LIFETIME_SECONDS));
  }

  @Test
  void whatAFinishedProposalRaisedIsForgottenButAnExpiredPendingOneIsKept() {
    Map<BigInteger, BigInteger> raised = new HashMap<>(Map.of(BigInteger.ONE, BigInteger.TEN,
        BigInteger.TWO, BigInteger.TEN, BigInteger.valueOf(3), BigInteger.TEN, BigInteger.valueOf(4), BigInteger.TEN));
    DrexClient.forgetFinished(raised, List.of(
        payment(1, "0xtoken-a", 10, SwapProposal.Status.EXECUTED, 1_000),
        payment(2, "0xtoken-a", 10, SwapProposal.Status.CANCELLED, 1_000),
        payment(3, "0xtoken-a", 10, SwapProposal.Status.PENDING, 0))); // expired, but it can still be cancelled
    assertEquals(java.util.Set.of(BigInteger.valueOf(3), BigInteger.valueOf(4)), raised.keySet());
  }

  @Test
  void aLockIsDroppedWhenTheLastUserClosesIt() throws Exception {
    String payer = "0x1111000000000000000000000000000000000001";
    int before = DrexClient.allowanceLocks();
    try (var first = DrexClient.allowanceLock(payer, "0xtoken-a")) {
      try (var second = DrexClient.allowanceLock(payer.toUpperCase().replace("0X", "0x"), "0xTOKEN-A")) {
        assertTrue(first == second, "the same payer and token share one lock");
        assertEquals(before + 1, DrexClient.allowanceLocks());
      }
      assertEquals(before + 1, DrexClient.allowanceLocks(), "kept while one still holds it");
    }
    assertEquals(before, DrexClient.allowanceLocks(), "dropped once the last one closed it");
  }

  @Test
  void threadsArrivingWhileOthersHoldOrWaitShareTheLockAndItIsDroppedAfter() throws Exception {
    String payer = "0x2222000000000000000000000000000000000002";
    int threads = 8;
    int before = DrexClient.allowanceLocks();
    int[] inside = {0};
    int[] most = {0};
    int[] waiting = {0};
    int[] mostWaiting = {0};
    var go = new java.util.concurrent.CountDownLatch(1);
    var pool = java.util.concurrent.Executors.newFixedThreadPool(threads);
    List<java.util.concurrent.Future<?>> done = new java.util.ArrayList<>();
    for (int i = 0; i < threads * 10; i++) {
      done.add(pool.submit(() -> {
        go.await();
        try (var lock = DrexClient.allowanceLock(payer, "0xtoken-a")) {
          synchronized (inside) {
            mostWaiting[0] = Math.max(mostWaiting[0], ++waiting[0]);
          }
          synchronized (lock) {
            synchronized (inside) {
              waiting[0]--;
              most[0] = Math.max(most[0], ++inside[0]);
            }
            Thread.sleep(2); // long enough for the others to arrive and wait
            synchronized (inside) {
              inside[0]--;
            }
          }
        }
        return null;
      }));
    }
    go.countDown();
    for (var f : done) {
      f.get();
    }
    pool.shutdown();
    assertTrue(mostWaiting[0] > 1, "threads did wait for the lock together");
    assertEquals(1, most[0], "never two holders at once");
    assertEquals(before, DrexClient.allowanceLocks(), "the lock was dropped once the last one closed it");
  }

  @Test
  void whatACancelCouldNotTakeBackIsHandedOnToTheNewestPendingPayment() {
    // P1 (100, expired but pending) raised 100; P2 (150) reused it and raised 50 only. Cancelling P1 lowers
    // nothing, since P2 still needs 150: its 100 goes to P2, so that cancelling P2 takes back all 150.
    Map<BigInteger, BigInteger> raised = new HashMap<>(Map.of(BigInteger.TWO, BigInteger.valueOf(50)));
    SwapProposal p1 = payment(1, "0xtoken-a", 100, SwapProposal.Status.PENDING, 0);
    SwapProposal p2 = payment(2, "0xtoken-a", 150, SwapProposal.Status.PENDING, 1_000);
    SwapProposal otherToken = payment(3, "0xtoken-c", 500, SwapProposal.Status.PENDING, 1_000);
    DrexClient.handOn(raised, BigInteger.valueOf(100), List.of(p1, p2, otherToken), 2_000, p1);
    assertEquals(BigInteger.valueOf(150), raised.get(BigInteger.TWO));
    assertEquals(null, raised.get(BigInteger.valueOf(3)), "another token's payment does not need it");
  }

  @Test
  void noPaymentIsHandedMoreThanItsAmount() {
    Map<BigInteger, BigInteger> raised = new HashMap<>();
    SwapProposal cancelled = payment(1, "0xtoken-a", 300, SwapProposal.Status.PENDING, 1_000);
    SwapProposal small = payment(2, "0xtoken-a", 40, SwapProposal.Status.PENDING, 1_000);
    SwapProposal newest = payment(3, "0xtoken-a", 100, SwapProposal.Status.PENDING, 1_000);
    DrexClient.handOn(raised, BigInteger.valueOf(300), List.of(cancelled, small, newest), 2_000, cancelled);
    assertEquals(BigInteger.valueOf(100), raised.get(BigInteger.valueOf(3)));
    assertEquals(BigInteger.valueOf(40), raised.get(BigInteger.TWO));
  }
}
