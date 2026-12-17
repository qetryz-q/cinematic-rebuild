plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val appVersionName = System.getenv("APP_VERSION")?.removePrefix("v") ?: "1.0.0"

android {
    namespace = "com.cinematic.rebuild"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.cinematic.rebuild"
        minSdk = 24
        targetSdk = 34
        versionCode = (System.currentTimeMillis() / 10000).toInt()
        versionName = appVersionName
    }

    signingConfigs {
        create("fixed") {
            storeFile = file("cinematic.p12")
            storePassword = "cinematic123"
            keyAlias = "cinematic"
            keyPassword = "cinematic123"
            storeType = "PKCS12"
        }
    }

    buildTypes {
        getByName("debug") {
            signingConfig = signingConfigs.getByName("fixed")
        }
    }

    packaging {
        jniLibs {
            useLegacyPackaging = true
        }
    }

    buildFeatures {
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
}
