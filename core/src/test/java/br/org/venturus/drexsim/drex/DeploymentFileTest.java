package br.org.venturus.drexsim.drex;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;

import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * deployment.json stays readable by builds that fail on a field they do not know: the deployment block is kept
 * in a file of its own, and only used for the deployment it was written for.
 */
class DeploymentFileTest {

  private static DrexDeployment deployment(String realDigital) {
    DrexDeployment d = new DrexDeployment();
    d.realDigital = realDigital;
    d.deployedAt = 42;
    d.deployedAtHash = "0xabc";
    return d;
  }

  @Test
  void theBlockIsKeptOutOfDeploymentJson(@TempDir Path dir) throws Exception {
    deployment("0x01").save(dir);
    assertFalse(Files.readString(dir.resolve("deployment.json")).contains("deployedAt"));
    DrexDeployment read = DrexDeployment.load(dir).orElseThrow();
    assertEquals(42, read.deployedAt);
    assertEquals("0xabc", read.deployedAtHash);
  }

  @Test
  void aBlockWrittenForAnotherDeploymentIsIgnored(@TempDir Path dir) throws Exception {
    deployment("0x01").save(dir);
    // An older build deploys a new network and rewrites only deployment.json.
    Files.writeString(dir.resolve("deployment.json"), "{\"realDigital\":\"0x02\"}");
    DrexDeployment read = DrexDeployment.load(dir).orElseThrow();
    assertEquals(0, read.deployedAt);
    assertNull(read.deployedAtHash);
  }

  @Test
  void aFieldThisBuildDoesNotKnowIsIgnored(@TempDir Path dir) throws Exception {
    Files.createDirectories(dir);
    Files.writeString(dir.resolve("deployment.json"), "{\"realDigital\":\"0x01\",\"deployedAt\":7,\"later\":true}");
    assertEquals("0x01", DrexDeployment.load(dir).orElseThrow().realDigital);
  }
}
