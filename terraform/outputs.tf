output "ingest_client_id" {
  description = "CF-Access-Client-Id header value for ingest requests"
  value       = cloudflare_zero_trust_access_service_token.ingest.client_id
  sensitive   = true
}

output "ingest_client_secret" {
  description = "CF-Access-Client-Secret header value for ingest requests (only shown at creation)"
  value       = cloudflare_zero_trust_access_service_token.ingest.client_secret
  sensitive   = true
}
