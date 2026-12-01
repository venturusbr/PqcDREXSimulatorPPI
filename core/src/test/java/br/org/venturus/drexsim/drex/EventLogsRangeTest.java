package br.org.venturus.drexsim.drex;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;

/** How the {@code eth_getLogs} range closes in on a node's limit. */
class EventLogsRangeTest {

  /** Reads {@code reads} full ranges from a node that serves at most {@code limit} blocks; returns the refusals. */
  private static int[] read(EventLogs logs, long limit, int reads) {
    int refusals = 0;
    int lateRefusals = 0;
    for (int served = 0; served < reads; ) {
      long size = logs.range();
      if (size > limit) {
        logs.refused(size);
        refusals++;
        if (served >= reads / 2) {
          lateRefusals++;
        }
      } else {
        logs.served(size);
        served++;
      }
    }
    return new int[] {refusals, lateRefusals};
  }

  @Test
  void aNodeThatServesTheFirstSizeIsNeverRefused() {
    EventLogs logs = EventLogs.startingAt(0);
    assertEquals(0, read(logs, 5000, 20)[0]);
    assertEquals(5000, logs.range());
  }

  @Test
  void aLimitBetweenHalfAndTheFirstSizeStopsCostingRefusals() {
    EventLogs logs = EventLogs.startingAt(0);
    int[] refusals = read(logs, 3000, 40);
    assertEquals(0, refusals[1], "no refusals once the range found the limit");
    assertTrue(refusals[0] <= 13, "a few refusals to find it, not one per read: " + refusals[0]);
    assertTrue(logs.range() <= 3000 && logs.range() > 2900, "close to the limit: " + logs.range());
  }

  @Test
  void aSmallLimitIsFoundToo() {
    EventLogs logs = EventLogs.startingAt(0);
    int[] refusals = read(logs, 100, 40);
    assertEquals(0, refusals[1]);
    assertTrue(logs.range() <= 100 && logs.range() >= 90, "close to the limit: " + logs.range());
  }
}
