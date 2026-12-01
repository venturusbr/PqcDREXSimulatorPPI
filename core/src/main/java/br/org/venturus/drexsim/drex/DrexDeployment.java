package br.org.venturus.drexsim.drex;

import com.fasterxml.jackson.annotation.JsonIgnore;
import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.SerializationFeature;
import java.io.IOException;
import java.math.BigInteger;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;

/**
 * Addresses of a deployed Drex network, kept in {@code deployment.json} in the data directory.
 * The same addresses are registered on chain in AddressDiscovery. Fields this build does not know, written by
 * a later one, are ignored.
 */
@JsonIgnoreProperties(ignoreUnknown = true)
public final class DrexDeployment {

  /** One participant's Real Tokenizado. */
  public record Tokenized(
      String participant, String symbol, BigInteger cnpj8, String address, String authority, String reserve) {}

  private static final ObjectMapper JSON = new ObjectMapper().enable(SerializationFeature.INDENT_OUTPUT);
  private static final String FILE = "deployment.json";

  public long chainId;
  /** BCB wallet that deployed the network: authority and admin of RealDigital. */
  public String authority;
  public String realDigital;
  public String str;
  public String realDigitalEnableAccount;
  public String realDigitalDefaultAccount;
  public String keyDictionary;
  public String swapOneStep;
  public String swapTwoSteps;
  public String addressDiscovery;
  public List<Tokenized> realTokenizados = new ArrayList<>();
  /**
   * Block the contracts were deployed after, so that events are read from it rather than from block 0; 0 when
   * not known. With {@link #deployedAtHash}, it is kept in a file of its own, {@value #BLOCK_FILE}, so that
   * builds that fail on a field they do not know can still read {@value #FILE}.
   */
  @JsonIgnore
  public long deployedAt;
  /**
   * Hash of block {@link #deployedAt}, or null. A network deployed again on a new chain may get the same
   * addresses: the block is only trusted while the chain still has this hash at that height.
   */
  @JsonIgnore
  public String deployedAtHash;

  private static final String BLOCK_FILE = "deployment-block.json";

  /** The contents of {@value #BLOCK_FILE}: the block, and the deployment it belongs to. */
  record DeployedBlock(String realDigital, long number, String hash) {}

  public Optional<Tokenized> tokenized(String symbol) {
    return realTokenizados.stream().filter(t -> t.symbol().equalsIgnoreCase(symbol)).findFirst();
  }

  public static Optional<DrexDeployment> load(Path dataDir) throws IOException {
    Path file = dataDir.resolve(FILE);
    if (!Files.exists(file)) {
      return Optional.empty();
    }
    DrexDeployment d = JSON.readValue(file.toFile(), DrexDeployment.class);
    Path block = dataDir.resolve(BLOCK_FILE);
    if (Files.exists(block)) {
      try {
        DeployedBlock b = JSON.readValue(block.toFile(), DeployedBlock.class);
        // Written for another deployment, by a build that did not keep it up to date: not this one's block.
        if (b.realDigital() != null && b.realDigital().equalsIgnoreCase(d.realDigital)) {
          d.deployedAt = b.number();
          d.deployedAtHash = b.hash();
        }
      } catch (IOException unreadable) {
        // Only a hint: events are read from block 0.
      }
    }
    return Optional.of(d);
  }

  public void save(Path dataDir) throws IOException {
    Files.createDirectories(dataDir);
    JSON.writeValue(dataDir.resolve(FILE).toFile(), this);
    Path block = dataDir.resolve(BLOCK_FILE);
    if (deployedAt > 0 && deployedAtHash != null) {
      JSON.writeValue(block.toFile(), new DeployedBlock(realDigital, deployedAt, deployedAtHash));
    } else {
      Files.deleteIfExists(block);
    }
  }
}
