variable "cloudflare_account_id" {
  description = "Cloudflare account ID"
  type        = string
  default     = "873434298737f95aa22fb19c1a3ccf6e"
}

variable "app_domain" {
  description = "Domain of the Workers application"
  type        = string
  default     = "sam-session-capture.geoff-873.workers.dev"
}

variable "allowed_email_domains" {
  description = "Email domains allowed to access the application"
  type        = list(string)
  default     = ["senseandmotion.co", "senseandmotion.ai"]
}
