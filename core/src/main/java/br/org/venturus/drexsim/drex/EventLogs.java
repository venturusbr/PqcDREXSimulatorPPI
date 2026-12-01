package br.org.venturus.drexsim.drex;

import java.io.IOException;
import java.math.BigInteger;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import org.web3j.protocol.Web3j;
import org.web3j.protocol.core.DefaultBlockParameter;
import org.web3j.protocol.core.DefaultBlockParameterName;
import org.web3j.protocol.core.methods.request.EthFilter;
import org.web3j.protocol.core.methods.response.EthLog;
import org.web3j.protocol.core.methods.response.Log;

/**
 * The logs of one event of one contract, from its deployment if known, else from block 0. Nodes limit how many
 * blocks one {@code eth_getLogs} may cover (Besu: 5000 by default), so the chain is read in ranges sized between
 * the largest the node served and the smallest it refused, which close in on its limit. What was read is kept,
 * per chain (its genesis block) and contract, so later reads only cover the new blocks.
 */
final class EventLogs {

  private static final long FIRST_RANGE = 5000;
  private static final Map<String, EventLogs> READ = new ConcurrentHashMap<>();

  private final List<Log> logs = new ArrayList<>();
  private long next;
  private long range = FIRST_RANGE;

  private EventLogs(long fromBlock) {
    this.next = Math.max(0, fromBlock);
  }

  /**
   * Every log of the event with signature hash {@code topic} emitted by {@code address}, oldest first. {@code
   * fromBlock} is a block the contract did not exist before, or 0 when that is not known.
   */
  static List<Log> of(Web3j web3j, String address, long fromBlock, String topic) throws IOException {
    return READ.computeIfAbsent(genesis(web3j) + "/" + address.toLowerCase() + "/" + topic, k -> new EventLogs(fromBlock))
        .read(web3j, address, topic);
  }

  /**
   * The hash of the chain's genesis block. Contract addresses repeat on a new network deployed by the same
   * accounts, so what is kept about a contract is kept per chain too.
   */
  static String genesis(Web3j web3j) throws IOException {
    return web3j.ethGetBlockByNumber(DefaultBlockParameterName.EARLIEST, false).send().getBlock().getHash();
  }

  private synchronized List<Log> read(Web3j web3j, String address, String topic) throws IOException {
    long latest = web3j.ethBlockNumber().send().getBlockNumber().longValueExact();
    while (next <= latest) {
      long to = Math.min(latest, next + range - 1);
      EthFilter filter = new EthFilter(DefaultBlockParameter.valueOf(BigInteger.valueOf(next)),
          DefaultBlockParameter.valueOf(BigInteger.valueOf(to)), address).addSingleTopic(topic);
      EthLog result = web3j.ethGetLogs(filter).send();
      if (result.hasError()) {
        if (range > 1 && result.getError().getMessage().toLowerCase().contains("range")) {
          refused(to - next + 1);
          continue;
        }
        throw new IOException("eth_getLogs failed: " + result.getError().getMessage());
      }
      for (EthLog.LogResult<?> r : result.getLogs()) {
        logs.add((Log) r.get());
      }
      // A shorter range at the chain's tip says nothing about the node's limit.
      if (to - next + 1 == range) {
        served(range);
      }
      next = to + 1;
    }
    return List.copyOf(logs);
  }

  /** Largest range the node served, and smallest it refused: its limit lies between them. */
  private long largestServed;
  private long smallestRefused = Long.MAX_VALUE;

  /**
   * The node refused {@code size} blocks: the next range is the largest one it served, or half this one, so a
   * read is retried at most once per size between those two.
   */
  void refused(long size) {
    smallestRefused = Math.min(smallestRefused, size);
    range = largestServed > 0 && largestServed < size ? largestServed : Math.max(1, size / 2);
  }

  /**
   * The node served {@code size} blocks: the next range is twice it, up to {@link #FIRST_RANGE}, while no range
   * was refused, else halfway to the smallest refused one. Once those two meet, the range stays put.
   */
  void served(long size) {
    largestServed = Math.max(largestServed, size);
    range = smallestRefused == Long.MAX_VALUE ? Math.min(FIRST_RANGE, size * 2)
        : Math.max(size, Math.min(FIRST_RANGE, (size + smallestRefused) / 2));
  }

  /** The size of the next range: for tests. */
  long range() {
    return range;
  }

  /** A reader starting at block {@code fromBlock}, outside the cache: for tests. */
  static EventLogs startingAt(long fromBlock) {
    return new EventLogs(fromBlock);
  }
}
