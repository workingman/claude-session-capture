output "ingest_url" {
  description = "HTTPS endpoint for the ingest function"
  value       = google_cloudfunctions2_function.ingest.url
}

output "auth_url" {
  description = "HTTPS endpoint for the OAuth signup page"
  value       = google_cloudfunctions2_function.auth.url
}

output "service_account" {
  description = "Service account used by the functions"
  value       = google_service_account.ingest.email
}

output "bucket" {
  description = "GCS bucket storing session data"
  value       = google_storage_bucket.sessions.name
}
