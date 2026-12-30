import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val secrets = Properties()
val secretsFile = rootProject.file("secrets.properties")
if (secretsFile.exists()) {
    secretsFile.inputStream().use { secrets.load(it) }
}

fun secret(name: String, fallback: String = ""): String =
    (secrets.getProperty(name) ?: fallback).replace("\"", "\\\"")

android {
    namespace = "com.intacsep.ble"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.intacsep.ble"
        minSdk = 26
        targetSdk = 34
        versionCode = 4
        versionName = "1.0.3"
        buildConfigField("String", "API_BASE_URL", "\"${secret("apiBaseUrl", "https://intacsep-api-dev.spotynet.com")}\"")
        buildConfigField("String", "SCANNER_KEY", "\"${secret("scannerKey")}\"")
        buildConfigField("String", "SCANNER_TOKEN", "\"${secret("scannerToken")}\"")
    }

    buildTypes {
        release {
            isMinifyEnabled = false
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
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.1")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.constraintlayout:constraintlayout:2.1.4")
}
