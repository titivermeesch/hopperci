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
    implementation("com.google.code.gson:gson:2.10.1")
}

java {
    toolchain.languageVersion.set(JavaLanguageVersion.of(21))
    disableAutoTargetJvm()
}

tasks.withType<JavaCompile> {
    options.release.set(8)
    options.encoding = "UTF-8"
}

tasks.processResources {
    filesMatching("plugin.yml") { expand("version" to project.version) }
}

tasks.shadowJar {
    archiveBaseName.set("hopper-harness")
    archiveClassifier.set("")
    archiveVersion.set("")
    relocate("com.google.gson", "dev.hopperci.harness.libs.gson")
    exclude("META-INF/versions/**", "module-info.class", "META-INF/maven/**")
}

tasks.jar { enabled = false }
tasks.build { dependsOn(tasks.shadowJar) }
