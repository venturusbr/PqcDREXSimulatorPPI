package br.org.venturus.drexsim.scenario;

import br.org.venturus.drexsim.chain.Chain;
import br.org.venturus.drexsim.chain.SentTransaction;
import br.org.venturus.drexsim.contracts.AddressDiscovery;
import br.org.venturus.drexsim.contracts.KeyDictionary;
import br.org.venturus.drexsim.contracts.RealDigital;
import br.org.venturus.drexsim.contracts.RealDigitalDefaultAccount;
import br.org.venturus.drexsim.contracts.RealDigitalEnableAccount;
import br.org.venturus.drexsim.contracts.RealTokenizado;
import br.org.venturus.drexsim.contracts.STR;
import br.org.venturus.drexsim.contracts.SwapOneStep;
import br.org.venturus.drexsim.contracts.SwapTwoSteps;
import br.org.venturus.drexsim.drex.DrexClient;
import br.org.venturus.drexsim.drex.DrexDeployment;
import br.org.venturus.drexsim.keystore.Account;
import br.org.venturus.drexsim.scenario.FlowResult.Status;
import br.org.venturus.drexsim.scenario.FlowResult.TxStat;
import java.math.BigInteger;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.function.Consumer;
import org.web3j.crypto.Hash;
import org.web3j.protocol.core.methods.response.TransactionReceipt;

/**
 * Runs the Drex use-case flows 0 to 18 (docs/use-case-flows.md) on a live network with every actor
 * signing under one {@link SignerProfile}. Each flow checks the on-chain state it must produce,
 * including the calls that must be refused; the transactions it sends are reported with their
 * receipts so the flows can be compared across DSAs.
 *
 * <p>Each run uses fresh accounts and a fresh deployment, so suites for different profiles can run
 * at the same time on the same network.
 */
public final class FlowSuite {

  public static final List<String> FLOW_NAMES =
      List.of(
          "Network setup",
          "Onboard participant",
          "Enable/disable own wallets",
          "Change default wallet",
          "STR mint",
          "STR burn",
          "Inter-bank RD transfer",
          "Deploy Real Tokenizado",
          "Onboard client",
          "Client deposit",
          "Client withdrawal",
          "Same-bank transfer",
          "Inter-bank swap, one step",
          "Inter-bank swap, two steps",
          "Key portability",
          "Freeze and unfreeze",
          "Forced transfer and redemption",
          "Emergency pause",
          "Address discovery");

  /** Flows that every later flow needs; when one fails the rest are skipped. */
  private static final Set<Integer> FOUNDATION = Set.of(0, 1, 7, 8);

  private static final BigInteger CNPJ_A = BigInteger.valueOf(11111111);
  private static final BigInteger CNPJ_B = BigInteger.valueOf(22222222);
  private static final BigInteger CPF_X = new BigInteger("12345678901");
  private static final BigInteger CPF_X2 = new BigInteger("23456789012");
  private static final BigInteger CPF_Y = new BigInteger("34567890123");

  private final String rpcUrl;
  private final SignerProfile profile;
  private final Consumer<String> log;
  private final List<SentTransaction> sent = new ArrayList<>();

  private Chain chain;
  private DrexDeployment d;
  private DrexClient drex;
  private Account bcb, bankA, reserveA, bankB, reserveB, clientX, clientX2, clientY, spare, bankANew, clientXatB;

  public FlowSuite(String rpcUrl, SignerProfile profile, Consumer<String> log) {
    this.rpcUrl = rpcUrl;
    this.profile = profile;
    this.log = log == null ? s -> {} : log;
  }

  public SignerProfile profile() {
    return profile;
  }

  public List<FlowResult> run() throws Exception {
    List<FlowResult> results = new ArrayList<>();
    try (Chain c = new Chain(rpcUrl)) {
      this.chain = c;
      chain.addListener(this::record);
      createActors();
      boolean foundationFailed = false;
      for (int flow = 0; flow < FLOW_NAMES.size(); flow++) {
        if (Thread.currentThread().isInterrupted()) {
          throw new InterruptedException("Flows stopped");
        }
        if (foundationFailed) {
          results.add(new FlowResult(profile.label(), flow, FLOW_NAMES.get(flow), Status.SKIPPED,
              "a setup flow failed", List.of(), 0));
          continue;
        }
        FlowResult result = runFlow(flow);
        if (Thread.currentThread().isInterrupted()) {
          throw new InterruptedException("Flows stopped"); // the flow failed because it was stopped
        }
        results.add(result);
        log.accept(String.format("[%s] flow %2d %-32s %s %s", profile.label(), flow, FLOW_NAMES.get(flow),
            result.status(), result.detail() == null ? "" : result.detail()));
        foundationFailed = result.status() == Status.FAIL && FOUNDATION.contains(flow);
      }
    }
    return results;
  }

  private FlowResult runFlow(int flow) {
    synchronized (sent) {
      sent.clear();
    }
    long t0 = System.currentTimeMillis();
    Status status = Status.PASS;
    String detail = null;
    try {
      switch (flow) {
        case 0 -> flow0NetworkSetup();
        case 1 -> flow1OnboardParticipants();
        case 2 -> flow2EnableDisableOwnWallets();
        case 3 -> flow3ChangeDefaultWallet();
        case 4 -> flow4StrMint();
        case 5 -> flow5StrBurn();
        case 6 -> flow6InterBankTransfer();
        case 7 -> flow7DeployRealTokenizado();
        case 8 -> flow8OnboardClients();
        case 9 -> flow9Deposits();
        case 10 -> flow10Withdrawals();
        case 11 -> flow11SameBankTransfer();
        case 12 -> flow12SwapOneStep();
        case 13 -> flow13SwapTwoSteps();
        case 14 -> flow14KeyPortability();
        case 15 -> flow15FreezeUnfreeze();
        case 16 -> flow16ForcedTransferAndRedemption();
        case 17 -> flow17Pause();
        case 18 -> flow18AddressDiscovery();
        default -> throw new IllegalArgumentException("No flow " + flow);
      }
    } catch (Exception | AssertionError e) {
      if (isInterrupt(e)) {
        Thread.currentThread().interrupt(); // stopped, not failed: run() ends at once
      }
      status = Status.FAIL;
      detail = rootMessage(e);
    }
    long millis = System.currentTimeMillis() - t0;
    return new FlowResult(profile.label(), flow, FLOW_NAMES.get(flow), status, detail, receipts(), millis);
  }

  /**
   * Whether {@code e} comes from the thread being interrupted (whose flag a catch may have cleared). A
   * read timeout is an {@link java.io.InterruptedIOException} too, but a failure, not a stop.
   */
  static boolean isInterrupt(Throwable e) {
    for (Throwable t = e; t != null; t = t.getCause() == t ? null : t.getCause()) {
      if (t instanceof InterruptedException || t instanceof java.nio.channels.ClosedByInterruptException
          || (t instanceof java.io.InterruptedIOException && !(t instanceof java.net.SocketTimeoutException))) {
        return true;
      }
    }
    return Thread.currentThread().isInterrupted();
  }

  // ------------------------------------------------------------------ flows

  private void flow0NetworkSetup() throws Exception {
    d = DrexClient.deployNetwork(chain, bcb, null);
    drex = new DrexClient(chain, d, null);
    AddressDiscovery discovery = AddressDiscovery.load(d.addressDiscovery, chain.web3j(), chain.readOnly(), chain.gasProvider());
    expectEquals(d.realDigital, discovery.addressDiscovery(Hash.sha3("RealDigital".getBytes())).send(), "RealDigital in AddressDiscovery");
    expect(rd(bcb).hasRole(DrexClient.MINTER_ROLE, d.str).send(), "STR has MINTER_ROLE");
    expect(rd(bcb).hasRole(DrexClient.MOVER_ROLE, d.swapTwoSteps).send(), "SwapTwoSteps has MOVER_ROLE");
  }

  private void flow1OnboardParticipants() throws Exception {
    drex.onboardParticipant(bcb, bankA, reserveA, CNPJ_A);
    drex.onboardParticipant(bcb, bankB, reserveB, CNPJ_B);
    expect(rd(bcb).verifyAccount(bankA.address()).send(), "bank A enabled");
    expect(rd(bcb).verifyAccount(reserveB.address()).send(), "reserve B enabled");
    expectEquals(bankA.address(), defaultAccount(bcb).defaultAccount(CNPJ_A).send(), "default wallet of bank A");
    // Issue #18: addDefaultAccount would replace bank A's default wallet, so the simulator refuses before sending.
    expectRefused("bank B onboarded with bank A's CNPJ8", () -> drex.onboardParticipant(bcb, bankB, reserveB, CNPJ_A));
    expectRefused("bank A onboarded again", () -> drex.onboardParticipant(bcb, bankA, reserveA, CNPJ_A));
    expectEquals(bankA.address(), defaultAccount(bcb).defaultAccount(CNPJ_A).send(),
        "default wallet of bank A after the refused onboardings");
  }

  private void flow2EnableDisableOwnWallets() throws Exception {
    enableAccount(bankA).enableAccount(spare.address()).send();
    expect(rd(bcb).verifyAccount(spare.address()).send(), "wallet enabled by its participant");
    enableAccount(spare).disableAccount().send();
    expect(!rd(bcb).verifyAccount(spare.address()).send(), "wallet disabled by itself");
  }

  private void flow3ChangeDefaultWallet() throws Exception {
    // The new default wallet must be enabled: spare was disabled in flow 2.
    expectRefused("a default wallet that is not enabled", () -> drex.changeDefaultWallet(bankA, CNPJ_A, spare.address()));
    expectRefused("bank B changes bank A's default wallet", () -> drex.changeDefaultWallet(bankB, CNPJ_A, bankB.address()));
    enableAccount(bankA).enableAccount(bankANew.address()).send();
    drex.changeDefaultWallet(bankA, CNPJ_A, bankANew.address());
    expectEquals(bankANew.address(), defaultAccount(bcb).defaultAccount(CNPJ_A).send(), "new default wallet");
    expectRefused("old default wallet changes it again",
        () -> defaultAccount(bankA).updateDefaultWallet(CNPJ_A, bankA.address()).send());
    expectRefused("the same default wallet again", () -> drex.changeDefaultWallet(bankANew, CNPJ_A, bankANew.address()));
  }

  private void flow4StrMint() throws Exception {
    drex.strMint(reserveA, reais(100_000));
    drex.strMint(reserveB, reais(100_000));
    drex.strMint(bankA, reais(5_000));
    expectEquals(reais(5_000), rd(bcb).balanceOf(bankA.address()).send(), "bank A RD");
    expectEquals(reais(5_000), rd(bcb).allowance(bankA.address(), d.str).send(), "STR allowance over bank A");
    expectRefused("STR mint by a non-participant", () -> str(clientX).requestToMint(BigInteger.ONE).send());
  }

  private void flow5StrBurn() throws Exception {
    str(bankA).requestToBurn(reais(1_000)).send();
    expectEquals(reais(4_000), rd(bcb).balanceOf(bankA.address()).send(), "bank A RD after burn");
  }

  private void flow6InterBankTransfer() throws Exception {
    expect(rd(bcb).verifyAccount(bankB.address()).send(), "recipient enabled");
    rd(bankA).transfer(bankB.address(), reais(500)).send();
    expectEquals(reais(500), rd(bcb).balanceOf(bankB.address()).send(), "bank B RD");
    expectRefused("transfer from a wallet that is not enabled", () -> rd(clientX).transfer(bankB.address(), BigInteger.ONE).send());
  }

  private void flow7DeployRealTokenizado() throws Exception {
    drex.deployRealTokenizado(bcb, bankA, reserveA, "Banco A", "BRLA", CNPJ_A);
    drex.deployRealTokenizado(bcb, bankB, reserveB, "Banco B", "BRLB", CNPJ_B);
    expectEquals(CNPJ_A, rt("BRLA", bcb).cnpj8().send(), "BRLA cnpj8");
    expectEquals(reserveB.address(), rt("BRLB", bcb).reserve().send(), "BRLB reserve");
    expect(rt("BRLB", bcb).hasRole(DrexClient.MINTER_ROLE, d.swapOneStep).send(), "SwapOneStep mints BRLB");
    // Issue #17: a symbol or CNPJ8 that already has a token is refused, so the existing token stays.
    String brla = d.tokenized("BRLA").orElseThrow().address();
    expectRefused("another token with symbol brla", () ->
        drex.deployRealTokenizado(bcb, bankB, reserveB, "Banco B", "brla", new BigInteger("33333333")));
    expectRefused("another token for bank A's CNPJ8", () ->
        drex.deployRealTokenizado(bcb, bankB, reserveB, "Banco B", "BRLC", CNPJ_A));
    expectRefused("BRLA again, already set up", () -> drex.deployRealTokenizado(bcb, bankA, reserveA, "Banco A", "BRLA", CNPJ_A));
    expectRefused("BRLA again with another reserve", () -> drex.deployRealTokenizado(bcb, bankA, bankA, "Banco A", "BRLA", CNPJ_A));
    expectEquals(brla, d.tokenized("BRLA").orElseThrow().address(), "BRLA after the refused deploys");
    expectEquals(brla, AddressDiscovery.load(d.addressDiscovery, chain.web3j(), chain.readOnly(), chain.gasProvider())
        .addressDiscovery(Hash.sha3(("RealTokenizado@" + CNPJ_A).getBytes())).send(), "AddressDiscovery entry of bank A");
    expectEquals(2, d.realTokenizados.size(), "Real Tokenizados");
  }

  private void flow8OnboardClients() throws Exception {
    drex.onboardClient(bankA, "BRLA", clientX, CPF_X, BigInteger.ONE, BigInteger.valueOf(101), BigInteger.ONE);
    drex.onboardClient(bankA, "BRLA", clientX2, CPF_X2, BigInteger.ONE, BigInteger.valueOf(102), BigInteger.ONE);
    drex.onboardClient(bankB, "BRLB", clientY, CPF_Y, BigInteger.TWO, BigInteger.valueOf(201), BigInteger.ONE);
    expectEquals(clientY.address(), keyDictionary(bcb).getWallet(DrexClient.clientKey(CPF_Y)).send(), "client Y key");
    KeyDictionary.CustomerData data = keyDictionary(bcb).getCustomerData(DrexClient.clientKey(CPF_X)).send();
    expectEquals(CPF_X, data.taxId, "client X CPF");
    expectEquals(bankA.address(), data.owner, "client X key owner");
    // Issue #16: KeyDictionary.addAccount would overwrite these keys, so the simulator refuses before sending.
    expectRefused("bank B onboarding client X's CPF for another wallet", () ->
        drex.onboardClient(bankB, "BRLB", clientY, CPF_X, BigInteger.TWO, BigInteger.valueOf(202), BigInteger.ONE));
    expectRefused("client X onboarded again under another CPF", () ->
        drex.onboardClient(bankA, "BRLA", clientX, new BigInteger("99999999999"), BigInteger.ONE, BigInteger.valueOf(103),
            BigInteger.ONE));
    expectRefused("client X onboarded again at its bank", () ->
        drex.onboardClient(bankA, "BRLA", clientX, CPF_X, BigInteger.ONE, BigInteger.valueOf(101), BigInteger.ONE));
    expectEquals(clientX.address(), keyDictionary(bcb).getWallet(DrexClient.clientKey(CPF_X)).send(),
        "client X key after the refused onboardings");
  }

  private void flow9Deposits() throws Exception {
    drex.deposit(bankA, "BRLA", clientX, reais(10_000));
    drex.deposit(bankA, "BRLA", clientX2, reais(2_000));
    drex.deposit(bankB, "BRLB", clientY, reais(1_000));
    expectEquals(reais(10_000), rt("BRLA", bcb).balanceOf(clientX.address()).send(), "client X BRLA");
    expectEquals(reais(1_000), rt("BRLB", bcb).balanceOf(clientY.address()).send(), "client Y BRLB");
  }

  private void flow10Withdrawals() throws Exception {
    // Option A: the client approves, the bank burns.
    rt("BRLA", clientX).approve(bankA.address(), reais(500)).send();
    rt("BRLA", bankA).burnFrom(clientX.address(), reais(500)).send();
    expectEquals(reais(9_500), rt("BRLA", bcb).balanceOf(clientX.address()).send(), "client X after withdrawal A");
    // Option B: forced by the bank.
    rt("BRLA", bankA).moveAndBurn(clientX2.address(), reais(200)).send();
    expectEquals(reais(1_800), rt("BRLA", bcb).balanceOf(clientX2.address()).send(), "client X2 after withdrawal B");
  }

  private void flow11SameBankTransfer() throws Exception {
    String receiver = keyDictionary(bcb).getWallet(DrexClient.clientKey(CPF_X2)).send();
    rt("BRLA", clientX).transfer(receiver, reais(1_000)).send();
    expectEquals(reais(8_500), rt("BRLA", bcb).balanceOf(clientX.address()).send(), "client X");
    expectEquals(reais(2_800), rt("BRLA", bcb).balanceOf(clientX2.address()).send(), "client X2");
  }

  private void flow12SwapOneStep() throws Exception {
    BigInteger reserveABefore = rd(bcb).balanceOf(reserveA.address()).send();
    String walletY = keyDictionary(bcb).getWallet(DrexClient.clientKey(CPF_Y)).send();
    drex.payOneStep(clientX, "BRLA", "BRLB", walletY, reais(1_500));
    expectEquals(reais(7_000), rt("BRLA", bcb).balanceOf(clientX.address()).send(), "client X BRLA");
    expectEquals(reais(2_500), rt("BRLB", bcb).balanceOf(clientY.address()).send(), "client Y BRLB");
    expectEquals(reserveABefore.subtract(reais(1_500)), rd(bcb).balanceOf(reserveA.address()).send(), "reserve A RD");
    expectRefused("swap without allowance", () -> swapOne(clientX)
        .executeSwap(d.tokenized("BRLA").orElseThrow().address(), d.tokenized("BRLB").orElseThrow().address(),
            walletY, reais(1)).send());
    // Client X2 is not a client of BRLB, so minting to it would revert: refused before the approval.
    BigInteger allowance = rt("BRLA", bcb).allowance(clientX.address(), d.swapOneStep).send();
    expectRefused("a payment to a receiver that is not a client of BRLB",
        () -> drex.payOneStep(clientX, "BRLA", "BRLB", clientX2.address(), reais(1)));
    expectEquals(allowance, rt("BRLA", bcb).allowance(clientX.address(), d.swapOneStep).send(),
        "allowance after the refused payment");
  }

  private void flow13SwapTwoSteps() throws Exception {
    BigInteger x = rt("BRLA", bcb).balanceOf(clientX.address()).send();
    // Refused before sending: a payment above the balance, and a receiver not enabled in the receiving token.
    expectRefused("a payment above the balance", () ->
        drex.startTwoStepPayment(clientX, "BRLA", "BRLB", clientY.address(), x.add(BigInteger.ONE)));
    expectRefused("a receiver not enabled in BRLB", () ->
        drex.startTwoStepPayment(clientX, "BRLA", "BRLB", clientX2.address(), reais(1)));
    expectEquals(BigInteger.ZERO, rt("BRLA", bcb).allowance(clientX.address(), d.swapTwoSteps).send(),
        "allowance after the refused proposals");
    // Bank A's reserve disabled in Real Digital: the swap could not move Real Digital out of it, so both kinds
    // of payment are refused before any approval.
    enableAccount(reserveA).disableAccount().send();
    BigInteger oneStep = rt("BRLA", bcb).allowance(clientX.address(), d.swapOneStep).send();
    expectRefusedWith("a two-step payment from a bank whose reserve is disabled", "is not enabled in Real Digital", () ->
        drex.startTwoStepPayment(clientX, "BRLA", "BRLB", clientY.address(), reais(1)));
    expectRefusedWith("a one-step payment from a bank whose reserve is disabled", "is not enabled in Real Digital", () ->
        drex.payOneStep(clientX, "BRLA", "BRLB", clientY.address(), reais(1)));
    expectEquals(BigInteger.ZERO, rt("BRLA", bcb).allowance(clientX.address(), d.swapTwoSteps).send(),
        "SwapTwoSteps allowance after the refused payments");
    expectEquals(oneStep, rt("BRLA", bcb).allowance(clientX.address(), d.swapOneStep).send(),
        "SwapOneStep allowance after the refused payments");
    enableAccount(bankANew).enableAccount(reserveA.address()).send();

    BigInteger accepted = drex.startTwoStepPayment(clientX, "BRLA", "BRLB", clientY.address(), reais(700)).proposalId();
    expectEquals(reais(2_500), rt("BRLB", bcb).balanceOf(clientY.address()).send(), "nothing moves at proposal");
    expectRefused("payer executes its own proposal", () -> swapTwo(clientX).executeSwap(accepted).send());
    expectRefused("payer accepts its own proposal", () -> drex.acceptTwoStepPayment(clientX, accepted));
    drex.acceptTwoStepPayment(clientY, accepted);
    expectEquals(reais(3_200), rt("BRLB", bcb).balanceOf(clientY.address()).send(), "client Y after acceptance");
    expectEquals(BigInteger.ONE, swapTwo(bcb).swapProposals(accepted).send().component6(), "EXECUTED");
    expectRefused("a payment accepted twice", () -> drex.acceptTwoStepPayment(clientY, accepted));

    // Client X's own approval of 40 covers part of the payment: proposing raises it by 60 only, and
    // cancelling takes back those 60, not the 100 of the payment.
    rt("BRLA", clientX).approve(d.swapTwoSteps, reais(40)).send();
    BigInteger cancelled = drex.startTwoStepPayment(clientX, "BRLA", "BRLB", clientY.address(), reais(100)).proposalId();
    expectEquals(reais(100), rt("BRLA", bcb).allowance(clientX.address(), d.swapTwoSteps).send(),
        "allowance after the proposal");
    expectRefused("cancelled by neither side", () -> drex.cancelTwoStepPayment(clientX2, cancelled, "not mine"));
    drex.cancelTwoStepPayment(clientX, cancelled, "changed my mind");
    expectEquals(BigInteger.TWO, swapTwo(bcb).swapProposals(cancelled).send().component6(), "CANCELLED");
    expectEquals(reais(40), rt("BRLA", bcb).allowance(clientX.address(), d.swapTwoSteps).send(),
        "allowance after the payer cancelled: its own approval stays");
    rt("BRLA", clientX).approve(d.swapTwoSteps, BigInteger.ZERO).send();
    expectRefused("a cancelled payment accepted", () -> drex.acceptTwoStepPayment(clientY, cancelled));
    expectEquals(reais(6_300), rt("BRLA", bcb).balanceOf(clientX.address()).send(), "client X after both");
  }

  private void flow14KeyPortability() throws Exception {
    byte[] key = DrexClient.clientKey(CPF_X);
    // Refused before sending: the key's own bank asking for it, and a CPF without a key.
    expectRefused("bank A asks for its own client's key", () ->
        drex.requestKey(bankA, "BRLA", clientX2, CPF_X, BigInteger.ONE, BigInteger.valueOf(199), BigInteger.ONE));
    expectRefused("a CPF without a key", () -> drex.requestKey(bankB, "BRLB", clientXatB, new BigInteger("99999999999"),
        BigInteger.TWO, BigInteger.valueOf(299), BigInteger.ONE));
    DrexClient.Proposed request =
        drex.requestKey(bankB, "BRLB", clientXatB, CPF_X, BigInteger.TWO, BigInteger.valueOf(299), BigInteger.ONE);
    BigInteger id = request.proposalId();
    expect(id != null, "one KeyRequested event");
    expect(rt("BRLB", bcb).verifyAccount(clientXatB.address()).send(), "new wallet enabled at bank B");
    expect(drex.keyRequests().stream().anyMatch(r -> r.id().equals(id) && r.owner().equalsIgnoreCase(bankA.address())
        && clientXatB.address().equalsIgnoreCase(r.wallet()) && CPF_X.equals(r.cpf())), "the request is open");
    expectRefused("bank B asks again", () ->
        drex.requestKey(bankB, "BRLB", clientXatB, CPF_X, BigInteger.TWO, BigInteger.valueOf(299), BigInteger.ONE));
    expectRefused("a participant that does not own the key authorizes it",
        () -> keyDictionary(bankB).authorizeKey(id, key).send());
    expectRefused("bank B authorizes its own request", () -> drex.authorizeKey(bankB, id));
    drex.authorizeKey(bankA, id);
    KeyDictionary.CustomerData data = keyDictionary(bcb).getCustomerData(key).send();
    expectEquals(bankB.address(), data.owner, "key owner after portability");
    expectEquals(clientXatB.address(), data.wallet, "key wallet after portability");
    expect(drex.keyRequests().stream().noneMatch(r -> r.id().equals(id)), "the request is closed");
    expectRefused("a request authorized twice", () -> drex.authorizeKey(bankA, id));
  }

  private void flow15FreezeUnfreeze() throws Exception {
    rt("BRLA", bankA).increaseFrozenBalance(clientX2.address(), reais(800)).send();
    expectEquals(reais(800), rt("BRLA", bcb).frozenBalanceOf(clientX2.address()).send(), "frozen");
    expectRefused("spending the frozen part", () -> rt("BRLA", clientX2).transfer(clientX.address(), reais(2_100)).send());
    rt("BRLA", clientX2).transfer(clientX.address(), reais(100)).send(); // the unfrozen part still moves
    rt("BRLA", bankA).decreaseFrozenBalance(clientX2.address(), reais(800)).send();
    expectEquals(BigInteger.ZERO, rt("BRLA", bcb).frozenBalanceOf(clientX2.address()).send(), "unfrozen");
    expectRefused("freeze by a wallet without FREEZER_ROLE",
        () -> rt("BRLA", clientX).increaseFrozenBalance(clientX2.address(), BigInteger.ONE).send());
  }

  private void flow16ForcedTransferAndRedemption() throws Exception {
    BigInteger x = rt("BRLA", bcb).balanceOf(clientX.address()).send();
    BigInteger x2 = rt("BRLA", bcb).balanceOf(clientX2.address()).send();
    rt("BRLA", bankA).move(clientX2.address(), clientX.address(), reais(300)).send();
    rt("BRLA", bankA).moveAndBurn(clientX2.address(), reais(100)).send();
    expectEquals(x.add(reais(300)), rt("BRLA", bcb).balanceOf(clientX.address()).send(), "receiver of the forced transfer");
    expectEquals(x2.subtract(reais(400)), rt("BRLA", bcb).balanceOf(clientX2.address()).send(), "holder after both");
    expectRefused("move by a wallet without MOVER_ROLE",
        () -> rt("BRLA", clientX).move(clientX2.address(), clientX.address(), BigInteger.ONE).send());
  }

  private void flow17Pause() throws Exception {
    rd(bcb).pause().send();
    expect(rd(bcb).paused().send(), "paused");
    expectRefused("STR mint while paused", () -> str(bankA).requestToMint(BigInteger.ONE).send());
    rd(bcb).unpause().send();
    expect(!rd(bcb).paused().send(), "unpaused");
    expectRefused("pause by a wallet without PAUSER_ROLE", () -> rd(bankA).pause().send());
  }

  private void flow18AddressDiscovery() throws Exception {
    AddressDiscovery discovery = AddressDiscovery.load(d.addressDiscovery, chain.web3j(), chain.readOnly(), chain.gasProvider());
    Map<String, String> expected = Map.of(
        "RealDigital", d.realDigital, "STR", d.str, "KeyDictionary", d.keyDictionary,
        "SwapOneStep", d.swapOneStep, "SwapTwoSteps", d.swapTwoSteps,
        "RealTokenizado@" + CNPJ_A, d.tokenized("BRLA").orElseThrow().address());
    for (Map.Entry<String, String> e : expected.entrySet()) {
      expectEquals(e.getValue(), discovery.addressDiscovery(Hash.sha3(e.getKey().getBytes())).send(), e.getKey());
    }
    expectRefused("updateAddress by a wallet without ACCESS_ROLE",
        () -> AddressDiscovery.load(d.addressDiscovery, chain.web3j(), chain.managerFor(bankA), chain.gasProvider())
            .updateAddress(Hash.sha3("RealDigital".getBytes()), bankA.address()).send());
  }

  // ------------------------------------------------------------------ helpers

  private void createActors() {
    bcb = actor("bcb");
    bankA = actor("bank-a");
    reserveA = actor("reserve-a");
    bankB = actor("bank-b");
    reserveB = actor("reserve-b");
    clientX = actor("client-x");
    clientX2 = actor("client-x2");
    clientY = actor("client-y");
    spare = actor("spare");
    bankANew = actor("bank-a-new");
    clientXatB = actor("client-x@b");
  }

  private Account actor(String name) {
    return Account.generate(profile.label() + "/" + name, profile.dsa(), profile.format());
  }

  private static BigInteger reais(long reais) {
    return BigInteger.valueOf(reais).multiply(BigInteger.valueOf(100));
  }

  private RealDigital rd(Account as) {
    return RealDigital.load(d.realDigital, chain.web3j(), chain.managerFor(as), chain.gasProvider());
  }

  private RealTokenizado rt(String symbol, Account as) {
    return drex.realTokenizado(symbol, as);
  }

  private STR str(Account as) {
    return STR.load(d.str, chain.web3j(), chain.managerFor(as), chain.gasProvider());
  }

  private RealDigitalEnableAccount enableAccount(Account as) {
    return RealDigitalEnableAccount.load(d.realDigitalEnableAccount, chain.web3j(), chain.managerFor(as), chain.gasProvider());
  }

  private RealDigitalDefaultAccount defaultAccount(Account as) {
    return RealDigitalDefaultAccount.load(d.realDigitalDefaultAccount, chain.web3j(), chain.managerFor(as), chain.gasProvider());
  }

  private KeyDictionary keyDictionary(Account as) {
    return drex.keyDictionary(as);
  }

  private SwapOneStep swapOne(Account as) {
    return SwapOneStep.load(d.swapOneStep, chain.web3j(), chain.managerFor(as), chain.gasProvider());
  }

  private SwapTwoSteps swapTwo(Account as) {
    return SwapTwoSteps.load(d.swapTwoSteps, chain.web3j(), chain.managerFor(as), chain.gasProvider());
  }

  @FunctionalInterface
  private interface Call {
    void run() throws Exception;
  }

  /** Asserts the call is refused, for the reason its message names: {@code reason} is part of it. */
  private static void expectRefusedWith(String what, String reason, Call call) {
    try {
      call.run();
    } catch (Exception refused) {
      if (refused.getMessage() == null || !refused.getMessage().contains(reason)) {
        throw new AssertionError("expected to be refused with \"" + reason + "\": " + what + ", but got: "
            + refused.getMessage(), refused);
      }
      return;
    }
    throw new AssertionError("expected to be refused: " + what);
  }

  /**
   * Asserts the call is refused. The node rejects it when the gas is estimated, so nothing is
   * mined, as it would be for a wallet that checks before sending.
   */
  private static void expectRefused(String what, Call call) {
    try {
      call.run();
    } catch (Exception expected) {
      return;
    }
    throw new AssertionError("expected to be refused: " + what);
  }

  private static void expect(Boolean condition, String what) {
    if (!Boolean.TRUE.equals(condition)) {
      throw new AssertionError("check failed: " + what);
    }
  }

  private static void expectEquals(Object expected, Object actual, String what) {
    boolean equal = expected instanceof String e && actual instanceof String a ? e.equalsIgnoreCase(a) : Objects.equals(expected, actual);
    if (!equal) {
      throw new AssertionError(what + ": expected " + expected + ", got " + actual);
    }
  }

  private static String rootMessage(Throwable e) {
    Throwable t = e;
    while (t.getCause() != null && t.getCause() != t) {
      t = t.getCause();
    }
    String message = t.getMessage() == null ? t.getClass().getSimpleName() : t.getMessage();
    return message.length() > 200 ? message.substring(0, 200) + "..." : message;
  }

  private void record(SentTransaction tx) {
    synchronized (sent) {
      sent.add(tx);
    }
  }

  private List<TxStat> receipts() {
    List<SentTransaction> copy;
    synchronized (sent) {
      copy = new ArrayList<>(sent);
    }
    List<TxStat> stats = new ArrayList<>();
    for (SentTransaction tx : copy) {
      if (!tx.accepted()) {
        continue;
      }
      try {
        TransactionReceipt r = chain.web3j().ethGetTransactionReceipt(tx.hash()).send().getTransactionReceipt().orElse(null);
        stats.add(new TxStat(tx.hash(), tx.account(), r == null ? 0 : r.getGasUsed().longValueExact(), tx.size(),
            tx.signatureLength(), tx.publicKeyLength(), r != null && r.isStatusOK()));
      } catch (Exception e) {
        stats.add(new TxStat(tx.hash(), tx.account(), 0, tx.size(), tx.signatureLength(), tx.publicKeyLength(), false));
      }
    }
    return stats;
  }
}
