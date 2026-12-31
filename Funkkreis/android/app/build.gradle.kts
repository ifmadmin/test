import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Eigene Signatur (optional): Datei "keystore.properties" neben dieser Datei
// oder die Umgebungsvariablen FUNKKREIS_KEYSTORE / _PASSWORD / _KEY_ALIAS /
// _KEY_PASSWORD. Ohne Angabe wird mit dem Debug-Schlüssel signiert.
val keystoreProps = Properties().apply {
    val f = rootProject.file("keystore.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}
fun signingValue(prop: String, env: String): String? =
    (keystoreProps.getProperty(prop) ?: System.getenv(env))?.takeIf { it.isNotBlank() }

val keystoreFile = signingValue("storeFile", "FUNKKREIS_KEYSTORE")
val defaultServerUrl = (project.findProperty("funkkreis.serverUrl") as String?).orEmpty().trim()

android {
    namespace = "de.funkkreis.app"
    compileSdk = 34

    defaultConfig {
        applicationId = "de.funkkreis.app"
        minSdk = 26
        targetSdk = 34
        versionCode = 3
        versionName = "1.0.2"
        buildConfigField("String", "DEFAULT_SERVER_URL", "\"$defaultServerUrl\"")
    }

    signingConfigs {
        if (keystoreFile != null) {
            create("release") {
                storeFile = file(keystoreFile)
                storePassword = signingValue("storePassword", "FUNKKREIS_KEYSTORE_PASSWORD")
                keyAlias = signingValue("keyAlias", "FUNKKREIS_KEY_ALIAS")
                keyPassword = signingValue("keyPassword", "FUNKKREIS_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.findByName("release") ?: signingConfigs.getByName("debug")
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
    }
}

dependencies {
    // Einzige Abhängigkeit: AndroidX Core (Benachrichtigungen, FileProvider für Kamerafotos)
    implementation("androidx.core:core-ktx:1.12.0")
}
