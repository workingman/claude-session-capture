// Auth module — IAP handles authentication at the infra level.
window.Auth = (function () {
  let currentUser = null;
  const listeners = [];

  async function checkAuth() {
    try {
      var res = await fetch("/api/me");
      if (res.ok) {
        currentUser = await res.json();
      }
    } catch (e) {
      currentUser = null;
    }
    listeners.forEach(function (fn) { fn(currentUser); });
  }

  return {
    signIn: function () { location.reload(); },
    signOut: function () {
      window.location.href = "/_gcp_iap/clear_login_cookie";
    },
    onAuthChange: function (fn) {
      listeners.push(fn);
      checkAuth();
    },
    getUser: function () { return currentUser; },
  };
})();
