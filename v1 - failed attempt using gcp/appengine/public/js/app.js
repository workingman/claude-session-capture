// App entry point — wires auth, router, and pages together
(function () {
  var nav = document.getElementById("nav");
  var btnSignin = document.getElementById("btn-signin");
  var userInfo = document.getElementById("user-info");
  var userAvatar = document.getElementById("user-avatar");
  var userName = document.getElementById("user-name");
  var btnSignout = document.getElementById("btn-signout");

  // Wire up sign-in / sign-out buttons
  btnSignin.addEventListener("click", function () { Auth.signIn(); });
  btnSignout.addEventListener("click", function () { Auth.signOut(); });

  // Register routes
  Router.register("/", function (el) {
    var tpl = document.getElementById("tpl-dashboard");
    el.appendChild(tpl.content.cloneNode(true));
  });

  Router.register("/setup", SetupPage);
  Router.register("/setup/callback", SetupPage);

  Router.register("/sessions/:id", function (el, params) {
    var tpl = document.getElementById("tpl-session");
    el.appendChild(tpl.content.cloneNode(true));
  });

  Router.register("/settings", function (el) {
    var tpl = document.getElementById("tpl-settings");
    el.appendChild(tpl.content.cloneNode(true));
  });

  Router.register("*", function (el) {
    var tpl = document.getElementById("tpl-not-found");
    el.appendChild(tpl.content.cloneNode(true));
  });

  // React to auth state
  Auth.onAuthChange(function (user) {
    if (user) {
      btnSignin.classList.add("hidden");
      userInfo.classList.remove("hidden");
      nav.classList.remove("hidden");
      userAvatar.src = user.photoURL || "";
      userName.textContent = user.displayName || user.email;
      Router.render();
    } else {
      btnSignin.classList.remove("hidden");
      userInfo.classList.add("hidden");
      nav.classList.add("hidden");
      // Show sign-in page
      var app = document.getElementById("app");
      app.innerHTML = "";
      var tpl = document.getElementById("tpl-signin");
      app.appendChild(tpl.content.cloneNode(true));
      var tplBtn = document.getElementById("tpl-btn-signin");
      if (tplBtn) tplBtn.addEventListener("click", function () { Auth.signIn(); });
    }
  });
})();
