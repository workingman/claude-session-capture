// Setup page — CLI onboarding via OAuth + server-side token exchange
window.SetupPage = function (container) {
  var tpl = document.getElementById("tpl-setup");
  container.appendChild(tpl.content.cloneNode(true));

  var btnAuthorize = container.querySelector("#btn-authorize");
  var setupStatus = container.querySelector("#setup-status");
  var setupResult = container.querySelector("#setup-result");
  var setupCommand = container.querySelector("#setup-command");
  var btnCopy = container.querySelector("#btn-copy-setup");

  var config = window.SESSION_CAPTURE_CONFIG;
  var REDIRECT_URI = location.origin + "/setup/callback";

  function getOAuthUrl() {
    var params = new URLSearchParams({
      client_id: config.oauthClientId,
      redirect_uri: REDIRECT_URI,
      response_type: "code",
      scope: "openid email",
      access_type: "offline",
      prompt: "consent",
      hd: config.workspaceDomain,
    });
    return "https://accounts.google.com/o/oauth2/v2/auth?" + params.toString();
  }

  // Check if returning from OAuth callback with a code
  var urlParams = new URLSearchParams(location.search);
  var code = urlParams.get("code");

  if (code) {
    setupStatus.innerHTML = "<p>Exchanging authorization code...</p>";
    exchangeCode(code);
  }

  btnAuthorize.addEventListener("click", function () {
    window.location.href = getOAuthUrl();
  });

  btnCopy.addEventListener("click", function () {
    navigator.clipboard.writeText(setupCommand.textContent).then(function () {
      btnCopy.textContent = "Copied!";
      setTimeout(function () {
        btnCopy.textContent = "Copy to clipboard";
      }, 2000);
    });
  });

  async function exchangeCode(code) {
    try {
      // IAP handles auth — just call the endpoint directly
      var res = await fetch("/api/exchange-token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: code,
          redirectUri: REDIRECT_URI,
        }),
      });

      var data = await res.json();

      if (data.setupScript) {
        setupCommand.textContent =
          "echo '" + data.setupScript + "' | base64 -d | bash";
        setupStatus.classList.add("hidden");
        setupResult.classList.remove("hidden");
      } else {
        setupStatus.innerHTML =
          '<p class="warn">' +
          (data.detail || data.error || "unknown error") +
          ". Try again.</p>";
        setupStatus.appendChild(btnAuthorize);
      }
    } catch (err) {
      setupStatus.innerHTML =
        '<p class="warn">Token exchange failed: ' +
        err.message + "</p>";
      setupStatus.appendChild(btnAuthorize);
    }

    history.replaceState(null, "", "/setup");
  }
};
