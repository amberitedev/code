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

// Minecraft 1.7 to 1.16 runs on Java 8.
tasks.withType<JavaCompile>().configureEach {
    options.release = 8
    options.compilerArgs.addAll(listOf("-Xlint:all,-options", "-Werror"))
}

tasks.jar {
    enabled = false
}

tasks.shadowJar {
    archiveFileName = "copal-run-agent.jar"
    // Committed, so `cargo add copal-run` needs no JDK.
    destinationDirectory = layout.projectDirectory
    manifest {
        attributes["Premain-Class"] = "copal.run.agent.Agent"
        attributes["Automatic-Module-Name"] = "copal.run.agent"
    }
    exclude("module-info.class", "META-INF/maven/**")
    // Java puts the agent on the class path, where mod loaders would find a second ASM.
    enableAutoRelocation = true
    relocationPrefix = "copal.run.shadow"
    addMultiReleaseAttribute = false
}

tasks.withType<AbstractArchiveTask>().configureEach {
    isPreserveFileTimestamps = false
    isReproducibleFileOrder = true
}
