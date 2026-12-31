import com.mikepenz.aboutlibraries.plugin.AboutLibrariesTask
import com.mikepenz.aboutlibraries.plugin.StrictMode
import java.time.ZoneOffset
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.util.Properties
import java.util.zip.ZipFile
import javax.inject.Inject

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("com.mikepenz.aboutlibraries.plugin")
}

// Third party notices (CLIENT-038). AboutLibraries lists the Android libraries
// with their licenses; the thirdPartyNotices task below turns that into the
// notices file. Its own per-variant tasks are off: the file is all we ship.
aboutLibraries {
    registerAndroidTasks = false
    includePlatform = false
    // Fail the build on a license that is not allowed or can't be found. The
    // open source licenses allowed match client/about.toml.
    strictMode = StrictMode.FAIL
    allowedLicenses = arrayOf(
        "MIT",
        "Apache-2.0",
        "BSD-2-Clause",
        "BSD-3-Clause",
        "ISC",
        "Zlib",
        "Unicode-3.0",
        "Unlicense",
        "CDLA-Permissive-2.0",
    )
    // Google's own terms, allowed only for Google's libraries. The notices
    // link to the terms, and also hold the open source notices these
    // libraries ship inside them.
    allowedLicensesMap = mapOf(
        "ASDKL" to listOf("com.google.android.gms", "com.google.android.odml"),
        "ML Kit Terms of Service" to listOf("com.google.mlkit", "com.google.android.gms"),
    )
}

data class VersionInfo(
    val baseVersion: String,
    val buildLabel: String,
    val androidVersionCode: Int
)

fun loadVersionInfo(clientRoot: File): VersionInfo {
    val versionFile = clientRoot.resolve("version.properties")
    val properties = Properties()
    versionFile.inputStream().use { properties.load(it) }

    val baseVersion = properties.getProperty("VERSION")
        ?: error("VERSION missing from ${versionFile.absolutePath}")
    // CI passes the code for the build's channel (virtue_android_build_version_code in
    // client/scripts/version.sh). Elsewhere it is the stable code, ANDROID_VERSION_CODE x 1000.
    val androidVersionCode = System.getenv("VIRTUE_ANDROID_BUILD_VERSION_CODE")
        ?.takeIf { it.isNotBlank() }?.toInt()
        ?: properties.getProperty("ANDROID_VERSION_CODE")?.toInt()?.times(1000)
        ?: error("ANDROID_VERSION_CODE missing from ${versionFile.absolutePath}")
    val buildDate = System.getenv("VIRTUE_BUILD_DATE")
        ?: ZonedDateTime.now(ZoneOffset.UTC).format(DateTimeFormatter.ISO_LOCAL_DATE)
    val gitShortHash = System.getenv("VIRTUE_GIT_SHORT_HASH")
        ?: System.getenv("GITHUB_SHA")?.take(7)
        ?: run {
            val process = ProcessBuilder(
                "git",
                "-C",
                clientRoot.parentFile.absolutePath,
                "rev-parse",
                "--short",
                "HEAD"
            )
                .redirectErrorStream(true)
                .start()
            val output = process.inputStream.bufferedReader().use { it.readText() }.trim()
            check(process.waitFor() == 0) {
                "git rev-parse failed while loading Android version info: $output"
            }
            output
        }

    return VersionInfo(
        baseVersion = baseVersion,
        buildLabel = "$baseVersion-dev-$buildDate-$gitShortHash",
        androidVersionCode = androidVersionCode
    )
}

val versionInfo = loadVersionInfo(rootDir.parentFile)

android {
    namespace = "org.virtueinitiative.virtue"
    compileSdk = 36

    defaultConfig {
        applicationId = "org.virtueinitiative.virtue"
        minSdk = 30
        // Google Play requires API 36 for new apps and updates from
        // 2026-08-31.
        targetSdk = 36
        versionCode = versionInfo.androidVersionCode
        versionName = versionInfo.buildLabel
        buildConfigField("String", "VIRTUE_BUILD_LABEL", "\"${versionInfo.buildLabel}\"")

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    signingConfigs {
        create("release") {
            System.getenv("ANDROID_KEYSTORE_PATH")?.let { keystorePath ->
                storeFile = file(keystorePath)
                storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("ANDROID_KEY_ALIAS")
                keyPassword = System.getenv("ANDROID_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
            signingConfig = signingConfigs.getByName("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        buildConfig = true
        viewBinding = true
    }

    // Puts the merged manifest on the unit tests' classpath (BuildRequirementsTest).
    testOptions {
        unitTests.isIncludeAndroidResources = true
    }

    sourceSets {
        getByName("main").jniLibs.srcDirs("src/main/jniLibs")
    }

    ndkVersion = "26.1.10909125"
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.activity:activity-ktx:1.9.2")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.6")
    implementation("androidx.work:work-runtime-ktx:2.9.1")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.8.1")
    implementation("com.google.mlkit:text-recognition:16.0.1")

    testImplementation("junit:junit:4.13.2")
    // The android.jar stubs throw on org.json; unit tests need the real thing.
    testImplementation("org.json:json:20240303")
    // Runs the screens on the JVM, for the screen story (TESTING.md).
    testImplementation("org.robolectric:robolectric:4.16.1")
}

// The screen story (`just e2e-android-screens`) needs the core built for this
// machine and a running API, so it runs only with -PscreenStory.
val screenStory = providers.gradleProperty("screenStory").isPresent
tasks.withType<Test>().configureEach {
    if (screenStory) {
        filter.includeTestsMatching("org.virtueinitiative.virtue.screen.*")
        systemProperty("java.library.path", rootDir.parentFile.resolve("target/debug"))
        // What it tests is not a Gradle input, so it is never up to date.
        outputs.upToDateWhen { false }
        outputs.cacheIf { false }
        testLogging.showStandardStreams = true
    } else {
        exclude("**/screen/**")
    }
}

val rustProfile = (project.findProperty("rustProfile") as String?) ?: "release"

val buildRustNative by tasks.registering(Exec::class) {
    group = "rust"
    description = "Build Rust JNI library for Android"

    workingDir = rootDir
    val cargoProfileFlag = if (rustProfile == "release") "--release" else ""
    commandLine(
        "bash", "-lc",
        """
        export ANDROID_SDK_ROOT="${'$'}{ANDROID_SDK_ROOT:-${'$'}HOME/Android/Sdk}"
        export ANDROID_HOME="${'$'}ANDROID_SDK_ROOT"
        export ANDROID_NDK_ROOT="${'$'}{ANDROID_NDK_ROOT:-${'$'}ANDROID_SDK_ROOT/ndk/26.1.10909125}"
        export ANDROID_NDK_HOME="${'$'}ANDROID_NDK_ROOT"
        export PATH="${'$'}HOME/.cargo/bin:${'$'}PATH"
        cargo ndk -t arm64-v8a -t x86_64 -o app/src/main/jniLibs build $cargoProfileFlag --locked --manifest-path rust/Cargo.toml
        """.trimIndent()
    )
}

// res/values*/strings_generated.xml is not committed: scripts/text.ts writes it from text/
// (docs/text.md). It runs on every build and leaves unchanged files alone.
val generateText by tasks.registering(Exec::class) {
    description = "Writes the string resources generated from text/"
    workingDir = rootDir.parentFile.parentFile
    commandLine("bash", "-lc", "export PATH=\"\$HOME/.bun/bin:\$PATH\"; exec bun scripts/text.ts")
}

tasks.named("preBuild").configure {
    dependsOn(buildRustNative, generateText)
}

// ---- Third party notices (CLIENT-038) -------------------------------------
//
// assets/THIRD_PARTY_NOTICES.txt, which the Licenses screen shows. Every
// variant ships the release build's list, since that is what users install.
// scripts/notices.ts writes it: THIRD_PARTY_NOTICES.md, the Rust crates
// (cargo-about), the Android libraries (AboutLibraries) and the open source
// notices Google ships inside the ML Kit and Play services AARs. Needs bun and
// cargo-about. It reruns only when one of its inputs changes.

val androidLibraries by tasks.registering(AboutLibrariesTask::class) {
    description = "Lists the release build's Android libraries and their licenses"
    variant = "release"
    resultDirectory = layout.buildDirectory.dir("notices/aboutlibraries").get().asFile
    dependsOn("collectDependencies")
}

abstract class ThirdPartyNoticesTask : DefaultTask() {
    @get:InputDirectory
    abstract val androidLibraries: DirectoryProperty

    /** The release runtime classpath's AARs, some of which carry Google's notices. */
    @get:InputFiles
    @get:PathSensitive(PathSensitivity.NAME_ONLY)
    abstract val aars: ConfigurableFileCollection

    /** What the script and the Rust half of the notices depend on. */
    @get:InputFiles
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val sources: ConfigurableFileCollection

    @get:Internal
    abstract val repoRoot: DirectoryProperty

    @get:OutputDirectory
    abstract val outputDir: DirectoryProperty

    @get:Inject
    abstract val exec: ExecOperations

    @TaskAction
    fun generate() {
        val work = temporaryDir.apply { deleteRecursively(); mkdirs() }
        androidLibraries.get().file("aboutlibraries.json").asFile
            .copyTo(work.resolve("aboutlibraries.json"))
        for (aar in aars.files.sortedBy { it.name }) {
            ZipFile(aar).use { zip ->
                val index = zip.getEntry("third_party_licenses.json") ?: return@use
                val text = zip.getEntry("third_party_licenses.txt")
                    ?: error("${aar.name} has third_party_licenses.json but no third_party_licenses.txt")
                val dir = work.resolve("bundled/${aar.nameWithoutExtension}").apply { mkdirs() }
                for (entry in listOf(index, text)) {
                    zip.getInputStream(entry).use { input ->
                        dir.resolve(entry.name).outputStream().use { input.copyTo(it) }
                    }
                }
            }
        }
        val root = repoRoot.get().asFile
        exec.exec {
            commandLine(
                "bash", "-lc",
                "export PATH=\"\$HOME/.bun/bin:\$HOME/.cargo/bin:\$PATH\"; " +
                    "exec bun scripts/notices.ts android --out \"\$1\" --android \"\$2\"",
                "notices", work.resolve("out").path, work.path,
            )
            workingDir = root
        }
        val out = outputDir.get().asFile.apply { deleteRecursively(); mkdirs() }
        work.resolve("out/android/THIRD_PARTY_NOTICES.txt")
            .copyTo(out.resolve("THIRD_PARTY_NOTICES.txt"))
    }
}

val thirdPartyNotices by tasks.registering(ThirdPartyNoticesTask::class) {
    description = "Writes the third party notices the app ships (CLIENT-038)"
    val repo = rootDir.parentFile.parentFile
    androidLibraries.set(layout.dir(this@Build_gradle.androidLibraries.map { it.resultDirectory }))
    aars.from(
        configurations.named("releaseRuntimeClasspath").map { classpath ->
            classpath.incoming.artifactView {
                attributes { attribute(Attribute.of("artifactType", String::class.java), "aar") }
            }.files
        }
    )
    sources.from(
        repo.resolve("THIRD_PARTY_NOTICES.md"),
        repo.resolve("scripts/notices.ts"),
        repo.resolve("client/about.toml"),
        repo.resolve("client/Cargo.lock"),
        fileTree(repo.resolve("client")) {
            include("Cargo.toml", "core/Cargo.toml", "text-detection/Cargo.toml", "android/rust/Cargo.toml")
        },
    )
    repoRoot.set(repo)
    outputDir.set(layout.buildDirectory.dir("generated/notices"))
}

androidComponents {
    onVariants { variant ->
        variant.sources.assets?.addGeneratedSourceDirectory(thirdPartyNotices, ThirdPartyNoticesTask::outputDir)
    }
}
