plugins {
    java
    id("com.gradleup.shadow") version "9.2.2"
}

group = "dev.hopperci"
version = "1.0.0"

repositories {
    mavenCentral()
    maven("https://repo.papermc.io/repository/maven-public/")
}

dependencies {
    compileOnly("io.papermc.paper:paper-api:1.20.4-R0.1-SNAPSHOT")
}

java {
    toolchain.languageVersion.set(JavaLanguageVersion.of(21))
}

tasks.withType<JavaCompile> {
    options.release.set(17)
    options.encoding = "UTF-8"
}

tasks.processResources {
    filesMatching("plugin.yml") { expand("version" to project.version) }
}

tasks.shadowJar {
    archiveBaseName.set("LeakyPlugin")
    archiveClassifier.set("")
    archiveVersion.set("")
}

tasks.jar { enabled = false }
tasks.build { dependsOn(tasks.shadowJar) }
