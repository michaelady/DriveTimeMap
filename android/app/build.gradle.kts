import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val localProperties = Properties()
val localPropertiesFile = rootProject.file("local.properties")
if (localPropertiesFile.exists()) {
    localPropertiesFile.inputStream().use { localProperties.load(it) }
}

fun mapsApiKey(): String {
    val fromFile = localProperties.getProperty("MAPS_API_KEY").orEmpty().trim()
    if (fromFile.isNotEmpty()) {
        return fromFile
    }
    return System.getenv("MAPS_API_KEY").orEmpty().trim()
}

fun orsApiKey(): String {
    val fromFile = localProperties.getProperty("OPENROUTESERVICE_API_KEY").orEmpty().trim()
    if (fromFile.isNotEmpty()) {
        return fromFile
    }
    return System.getenv("OPENROUTESERVICE_API_KEY").orEmpty().trim()
}

android {
    namespace = "io.github.michaelady.drivetimemap"
    compileSdk = 35

    defaultConfig {
        applicationId = "io.github.michaelady.drivetimemap"
        minSdk = 24
        targetSdk = 35
        versionCode = 1
        versionName = "1.0"
        manifestPlaceholders["MAPS_API_KEY"] = mapsApiKey()
        buildConfigField("String", "MAPS_API_KEY", "\"${mapsApiKey().replace("\"", "\\\"")}\"")
        buildConfigField("String", "OPENROUTESERVICE_API_KEY", "\"${orsApiKey().replace("\"", "\\\"")}\"")
        buildConfigField(
            "String",
            "VALHALLA_ISOCHRONE_URL",
            "\"https://valhalla1.openstreetmap.de/isochrone\"",
        )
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
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.constraintlayout:constraintlayout:2.2.0")
    implementation("com.google.android.gms:play-services-maps:19.0.0")
    implementation("com.google.android.gms:play-services-location:21.3.0")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}
