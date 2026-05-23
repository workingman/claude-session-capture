# ── Identity Providers ────────────────────────────────────────────────
#
# The Google IdP was configured manually in the CF dashboard with OAuth
# credentials. TF manages the resource but ignores the config block so
# it never needs (or leaks) the client secret.

resource "cloudflare_zero_trust_access_identity_provider" "google" {
  account_id = var.cloudflare_account_id
  name       = "Google"
  type       = "google"

  config = {}

  lifecycle {
    ignore_changes = [config]
  }
}

# ── Policies (standalone, referenced by applications) ────────────────

resource "cloudflare_zero_trust_access_policy" "allow_team" {
  account_id = var.cloudflare_account_id
  name       = "sam-workspace-users"
  decision   = "allow"

  include = [
    for domain in var.allowed_email_domains : {
      email_domain = { domain = domain }
    }
  ]
}

resource "cloudflare_zero_trust_access_policy" "ingest_service_auth" {
  account_id = var.cloudflare_account_id
  name       = "ingest-service-token"
  decision   = "non_identity"

  include = [{
    service_token = { token_id = cloudflare_zero_trust_access_service_token.ingest.id }
  }]
}

# ── Main Application (browser access, Google login) ──────────────────

resource "cloudflare_zero_trust_access_application" "main" {
  account_id       = var.cloudflare_account_id
  name             = "Claude Session Capture"
  domain           = var.app_domain
  type             = "self_hosted"
  session_duration = "24h"
  allowed_idps     = [cloudflare_zero_trust_access_identity_provider.google.id]

  auto_redirect_to_identity = true

  policies = [
    {
      id         = cloudflare_zero_trust_access_policy.allow_team.id
      precedence = 1
    },
  ]
}

# ── Ingest Endpoint (service token, no browser login) ────────────────

resource "cloudflare_zero_trust_access_service_token" "ingest" {
  account_id = var.cloudflare_account_id
  name       = "session-capture-ingest"
  duration   = "8760h" # 1 year
}

resource "cloudflare_zero_trust_access_application" "ingest" {
  account_id       = var.cloudflare_account_id
  name             = "Session Capture Ingest"
  domain           = "${var.app_domain}/ingest"
  type             = "self_hosted"
  session_duration = "24h"

  policies = [
    {
      id         = cloudflare_zero_trust_access_policy.ingest_service_auth.id
      precedence = 1
    },
  ]
}
