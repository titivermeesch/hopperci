plugins {
    java
    id("com.gradleup.shadow") version "9.2.2"
}

repositories { mavenCentral() }

dependencies {
    implementation("org.ow2.asm:asm:9.8")
}

java {
    toolchain.languageVersion.set(JavaLanguageVersion.of(21))
    disableAutoTargetJvm()
}

tasks.withType<JavaCompile> {
    options.release.set(8)
    options.encoding = "UTF-8"
}

tasks.shadowJar {
    archiveBaseName.set("hopper-clock")
    archiveClassifier.set("")
    archiveVersion.set("")
    relocate("org.objectweb.asm", "dev.hopperci.clock.asm")
    exclude("META-INF/versions/**", "module-info.class", "META-INF/maven/**")
    manifest {
        attributes(
            "Premain-Class" to "dev.hopperci.clock.ClockAgent",
            "Boot-Class-Path" to "hopper-clock.jar",
            "Can-Retransform-Classes" to "false",
        )
    }
}

tasks.jar { enabled = false }
tasks.build { dependsOn(tasks.shadowJar) }
