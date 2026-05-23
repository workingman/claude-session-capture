// Simple SPA router — hash-free, uses History API
window.Router = (function () {
  const routes = {};
  let currentCleanup = null;

  function register(path, handler) {
    routes[path] = handler;
  }

  function navigate(path, replace) {
    if (replace) {
      history.replaceState(null, "", path);
    } else {
      history.pushState(null, "", path);
    }
    render(path);
  }

  function render(path) {
    path = path || location.pathname;

    // Clean up previous page
    if (currentCleanup) {
      currentCleanup();
      currentCleanup = null;
    }

    // Match route (exact or pattern)
    let handler = routes[path];
    let params = {};

    if (!handler) {
      // Try pattern matching for /sessions/:id
      for (var pattern in routes) {
        var regex = pattern.replace(/:(\w+)/g, "(?<$1>[^/]+)");
        var match = path.match(new RegExp("^" + regex + "$"));
        if (match) {
          handler = routes[pattern];
          params = match.groups || {};
          break;
        }
      }
    }

    if (!handler) handler = routes["*"];

    var app = document.getElementById("app");
    app.innerHTML = "";

    if (handler) {
      currentCleanup = handler(app, params) || null;
    }

    // Update nav active state
    document.querySelectorAll("nav a").forEach(function (a) {
      a.classList.toggle("active", a.getAttribute("data-route") === path);
    });
  }

  // Handle back/forward
  window.addEventListener("popstate", function () { render(); });

  // Intercept nav link clicks
  document.addEventListener("click", function (e) {
    var link = e.target.closest("a[data-route]");
    if (link) {
      e.preventDefault();
      navigate(link.getAttribute("href"));
    }
  });

  return { register: register, navigate: navigate, render: render };
})();
