variable "project" {
  description = "GCP project ID"
  type        = string
  default     = "gwr-gdocs"
}

variable "region" {
  description = "GCP region"
  type        = string
  default     = "northamerica-northeast1"
}

variable "bucket_name" {
  description = "GCS bucket for session storage"
  type        = string
  default     = "sam-session-capture"
}

variable "workspace_domain" {
  description = "Google Workspace domain for IAM and OAuth consent"
  type        = string
  default     = "senseandmotion.co"
}

variable "support_email" {
  description = "Support email shown on OAuth consent screen"
  type        = string
  default     = "geoff@senseandmotion.co"
}

variable "api_key" {
  description = "API key for ingest endpoint auth (pass via TF_VAR_api_key)"
  type        = string
  sensitive   = true
}

variable "oauth_client_id" {
  description = "OAuth 2.0 client ID (create in GCP console, pass via TF_VAR_oauth_client_id)"
  type        = string
  sensitive   = true
}

variable "oauth_client_secret" {
  description = "OAuth 2.0 client secret (pass via TF_VAR_oauth_client_secret)"
  type        = string
  sensitive   = true
}
