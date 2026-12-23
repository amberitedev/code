plugins {
    java
    id("com.gradleup.shadow") version "9.2.2"
}

repositories {
    mavenCentral()
}

dependencies {
    implementation("org.ow2.asm:asm:9.9")
    implementation("org.ow2.asm:asm-tree:9.9")
}

// Minecraft 1.8 to 1.16 runs on Java 8.
tasks.withType<JavaCompile>().configureEach {
    options.release = 8
    options.compilerArgs.addAll(listOf("-Xlint:all,-options", "-Werror"))
}

tasks.jar {
    enabled = false
}

tasks.shadowJar {
    archiveFileName = "mcrun-agent.jar"
    // Committed, so `cargo add mcrun` needs no JDK.
    destinationDirectory = layout.projectDirectory
    manifest {
        attributes["Premain-Class"] = "dev.amberite.mcrun.agent.Agent"
        attributes["Automatic-Module-Name"] = "dev.amberite.mcrun.agent"
    }
    exclude("module-info.class", "META-INF/maven/**")
    // Java puts the agent on the class path, where mod loaders would find a second ASM.
    enableAutoRelocation = true
    relocationPrefix = "dev.amberite.mcrun.shadow"
    addMultiReleaseAttribute = false
}

tasks.withType<AbstractArchiveTask>().configureEach {
    isPreserveFileTimestamps = false
    isReproducibleFileOrder = true
}
