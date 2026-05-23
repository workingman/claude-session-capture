terraform {
  required_version = ">= 1.5"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 5.0"
    }
    archive = {
      source  = "hashicorp/archive"
      version = "~> 2.0"
    }
  }
}

provider "google" {
  project = var.project
  region  = var.region
}

# ---------------------------------------------------------------------------
# APIs
# ---------------------------------------------------------------------------
locals {
  required_apis = [
    "cloudfunctions.googleapis.com",
    "cloudbuild.googleapis.com",
    "storage.googleapis.com",
    "run.googleapis.com",
    "artifactregistry.googleapis.com",
    "secretmanager.googleapis.com",
    "iap.googleapis.com",
  ]
}

resource "google_project_service" "apis" {
  for_each           = toset(local.required_apis)
  service            = each.value
  disable_on_destroy = false
}

# ---------------------------------------------------------------------------
# Service account — least privilege
# ---------------------------------------------------------------------------
resource "google_service_account" "ingest" {
  account_id   = "session-ingest-sa"
  display_name = "Session Ingest Function"
}

# ---------------------------------------------------------------------------
# Secret Manager — API key + OAuth credentials
# ---------------------------------------------------------------------------
resource "google_secret_manager_secret" "api_key" {
  secret_id = "session-capture-api-key"

  replication {
    user_managed {
      replicas {
        location = var.region
      }
    }
  }

  depends_on = [google_project_service.apis["secretmanager.googleapis.com"]]
}

resource "google_secret_manager_secret_version" "api_key" {
  secret      = google_secret_manager_secret.api_key.id
  secret_data = var.api_key
}

resource "google_secret_manager_secret" "oauth_client_id" {
  secret_id = "session-capture-oauth-client-id"

  replication {
    user_managed {
      replicas {
        location = var.region
      }
    }
  }

  depends_on = [google_project_service.apis["secretmanager.googleapis.com"]]
}

resource "google_secret_manager_secret_version" "oauth_client_id" {
  secret      = google_secret_manager_secret.oauth_client_id.id
  secret_data = var.oauth_client_id
}

resource "google_secret_manager_secret" "oauth_client_secret" {
  secret_id = "session-capture-oauth-client-secret"

  replication {
    user_managed {
      replicas {
        location = var.region
      }
    }
  }

  depends_on = [google_project_service.apis["secretmanager.googleapis.com"]]
}

resource "google_secret_manager_secret_version" "oauth_client_secret" {
  secret      = google_secret_manager_secret.oauth_client_secret.id
  secret_data = var.oauth_client_secret
}

# Grant SA access to all secrets
resource "google_secret_manager_secret_iam_member" "sa_api_key" {
  secret_id = google_secret_manager_secret.api_key.secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.ingest.email}"
}

resource "google_secret_manager_secret_iam_member" "sa_oauth_client_id" {
  secret_id = google_secret_manager_secret.oauth_client_id.secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.ingest.email}"
}

resource "google_secret_manager_secret_iam_member" "sa_oauth_client_secret" {
  secret_id = google_secret_manager_secret.oauth_client_secret.secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.ingest.email}"
}

# ---------------------------------------------------------------------------
# OAuth consent screen (internal — Workspace users only)
# ---------------------------------------------------------------------------
# NOTE: Consent screen / IAP brand managed manually in GCP console.
# The google_iap_brand API was shut down 2026-03-19.

# ---------------------------------------------------------------------------
# GCS bucket — versioned, write-only for SA
# ---------------------------------------------------------------------------
resource "google_storage_bucket" "sessions" {
  name                        = var.bucket_name
  location                    = var.region
  uniform_bucket_level_access = true

  versioning {
    enabled = true
  }

  depends_on = [google_project_service.apis["storage.googleapis.com"]]
}

resource "google_storage_bucket_iam_member" "sa_writer" {
  bucket = google_storage_bucket.sessions.name
  role   = "roles/storage.objectCreator"
  member = "serviceAccount:${google_service_account.ingest.email}"
}

# ---------------------------------------------------------------------------
# Function source (shared by both functions)
# ---------------------------------------------------------------------------
data "archive_file" "function_source" {
  type        = "zip"
  source_dir  = "${path.module}/../functions"
  output_path = "${path.module}/.build/source.zip"
}

resource "google_storage_bucket" "function_source" {
  name                        = "${var.project}-gcf-source"
  location                    = var.region
  uniform_bucket_level_access = true

  depends_on = [google_project_service.apis["storage.googleapis.com"]]
}

resource "google_storage_bucket_object" "function_source" {
  name   = "session-capture/${data.archive_file.function_source.output_md5}.zip"
  bucket = google_storage_bucket.function_source.name
  source = data.archive_file.function_source.output_path
}

# ---------------------------------------------------------------------------
# Cloud Function — ingest (receives session data)
# ---------------------------------------------------------------------------
resource "google_cloudfunctions2_function" "ingest" {
  name     = "session-ingest"
  location = var.region

  build_config {
    runtime     = "nodejs20"
    entry_point = "ingest"

    source {
      storage_source {
        bucket = google_storage_bucket.function_source.name
        object = google_storage_bucket_object.function_source.name
      }
    }
  }

  service_config {
    available_memory      = "256M"
    timeout_seconds       = 60
    service_account_email = google_service_account.ingest.email

    environment_variables = {
      BUCKET_NAME = google_storage_bucket.sessions.name
      SECRET_NAME = google_secret_manager_secret_version.api_key.name
    }
  }

  depends_on = [
    google_project_service.apis["cloudfunctions.googleapis.com"],
    google_project_service.apis["run.googleapis.com"],
    google_project_service.apis["artifactregistry.googleapis.com"],
    google_project_service.apis["cloudbuild.googleapis.com"],
  ]
}

# ---------------------------------------------------------------------------
# Cloud Function — auth (OAuth signup page)
# ---------------------------------------------------------------------------
resource "google_cloudfunctions2_function" "auth" {
  name     = "session-auth"
  location = var.region

  build_config {
    runtime     = "nodejs20"
    entry_point = "auth"

    source {
      storage_source {
        bucket = google_storage_bucket.function_source.name
        object = google_storage_bucket_object.function_source.name
      }
    }
  }

  service_config {
    available_memory      = "256M"
    timeout_seconds       = 60
    service_account_email = google_service_account.ingest.email

    environment_variables = {
      OAUTH_CLIENT_ID_SECRET     = google_secret_manager_secret_version.oauth_client_id.name
      OAUTH_CLIENT_SECRET_SECRET = google_secret_manager_secret_version.oauth_client_secret.name
      API_KEY_SECRET             = google_secret_manager_secret_version.api_key.name
      INGEST_URL                 = google_cloudfunctions2_function.ingest.url
      WORKSPACE_DOMAIN           = var.workspace_domain
    }
  }

  depends_on = [
    google_project_service.apis["cloudfunctions.googleapis.com"],
    google_project_service.apis["run.googleapis.com"],
    google_project_service.apis["artifactregistry.googleapis.com"],
    google_project_service.apis["cloudbuild.googleapis.com"],
  ]
}

# ---------------------------------------------------------------------------
# IAM — domain-wide invoker for both functions
# ---------------------------------------------------------------------------
resource "google_cloud_run_v2_service_iam_member" "ingest_invoker" {
  name     = google_cloudfunctions2_function.ingest.service_config[0].service
  location = var.region
  role     = "roles/run.invoker"
  member   = "domain:${var.workspace_domain}"
}

resource "google_cloud_run_v2_service_iam_member" "auth_invoker" {
  name     = google_cloudfunctions2_function.auth.service_config[0].service
  location = var.region
  role     = "roles/run.invoker"
  member   = "domain:${var.workspace_domain}"
}
