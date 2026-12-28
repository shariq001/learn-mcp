const BASE_STYLES = `
  :root { color-scheme: light dark; font-family: system-ui, -apple-system, sans-serif; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #0f172a; color: #f8fafc; padding: 1rem; }
  main { width: 100%; max-width: 440px; background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 1.75rem; box-shadow: 0 20px 40px rgba(0,0,0,0.35); }
  h1 { margin: 0 0 0.35rem; font-size: 1.35rem; }
  p.sub { margin: 0 0 1.25rem; color: #94a3b8; font-size: 0.92rem; line-height: 1.45; }
  label { display: block; font-size: 0.85rem; font-weight: 600; margin-bottom: 0.35rem; color: #cbd5e1; }
  input { width: 100%; box-sizing: border-box; padding: 0.65rem 0.75rem; border-radius: 8px; border: 1px solid #475569; background: #0f172a; color: #f8fafc; margin-bottom: 1rem; font-size: 0.95rem; }
  button { width: 100%; padding: 0.7rem 1rem; border: 0; border-radius: 8px; font-weight: 600; font-size: 0.95rem; cursor: pointer; background: #3b82f6; color: white; }
  button:hover { background: #2563eb; }
  button:disabled { opacity: 0.6; cursor: not-allowed; }
  button.secondary { background: #334155; color: #e2e8f0; margin-top: 0.5rem; }
  button.secondary:hover { background: #475569; }
  .tabs { display: flex; gap: 0.5rem; margin-bottom: 1.15rem; }
  .tabs button { background: #0f172a; border: 1px solid #334155; color: #94a3b8; }
  .tabs button.active { background: #3b82f6; border-color: #3b82f6; color: white; }
  .error { background: rgba(239,68,68,0.15); border: 1px solid #ef4444; color: #fecaca; padding: 0.65rem 0.75rem; border-radius: 8px; font-size: 0.88rem; margin-bottom: 1rem; display: none; }
  .info { background: #0f172a; border: 1px solid #334155; border-radius: 8px; padding: 0.85rem; margin-bottom: 1.15rem; font-size: 0.88rem; word-break: break-word; }
  .org-list { display: grid; gap: 0.5rem; margin-bottom: 1rem; }
  .org-option { display: flex; align-items: center; gap: 0.65rem; background: #0f172a; border: 1px solid #334155; border-radius: 8px; padding: 0.7rem 0.85rem; cursor: pointer; margin-bottom: 0; }
  .org-option input { width: auto; margin: 0; }
  .org-name { font-weight: 600; color: #f8fafc; }
  .org-slug { font-size: 0.8rem; color: #94a3b8; }
  .divider { border-top: 1px solid #334155; margin: 1rem 0; padding-top: 1rem; }
  .hidden { display: none; }
`;

function renderHtmlPage(title: string, body: string, script: string): Response {
  const nonce = crypto.randomUUID().replace(/-/g, "");
  return new Response(
    `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${title} — Stockroom MCP</title>
  <style>${BASE_STYLES}</style>
</head>
<body>
  <main>
    ${body}
  </main>
  <script nonce="${nonce}">
    async function signOutSession() {
      try {
        const res = await fetch("/api/auth/sign-out", {
          method: "POST",
          credentials: "same-origin",
        });
        return res.ok;
      } catch {
        return false;
      }
    }
    ${script}
  </script>
</body>
</html>`,
    {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Frame-Options": "DENY",
        "Content-Security-Policy": `default-src 'self'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
      },
    },
  );
}

export function renderLoginPage(): Response {
  return renderHtmlPage(
    "Sign in",
    `<h1>Stockroom Sales</h1>
    <p class="sub">Sign in, create an account, or use your company's SSO to connect your AI assistant.</p>
    <div id="existing-session" class="info hidden">
      <div><strong>Currently signed in as:</strong> <span id="existing-email"></span></div>
      <button id="signout-existing-btn" type="button" class="secondary" style="margin-top:0.65rem">Sign out to switch accounts</button>
    </div>
    <div class="tabs">
      <button id="tab-signin" type="button" class="active">Sign in</button>
      <button id="tab-signup" type="button">Create account</button>
      <button id="tab-sso" type="button">Company SSO</button>
    </div>
    <div id="error" class="error" role="alert"></div>
    <form id="auth-form">
      <div id="name-wrap" class="hidden">
        <label for="name">Full name</label>
        <input id="name" name="name" type="text" autocomplete="name" placeholder="Amina Khan" />
      </div>
      <label for="email">Work email</label>
      <input id="email" name="email" type="email" required autocomplete="email" placeholder="you@company.com" />
      <div id="password-wrap">
        <label for="password">Password</label>
        <input id="password" name="password" type="password" required minlength="8" autocomplete="current-password" placeholder="At least 8 characters" />
      </div>
      <div id="provider-wrap" class="hidden">
        <label for="provider-id">SSO Provider ID (optional)</label>
        <input id="provider-id" name="providerId" type="text" placeholder="Leave blank to match by email domain" />
      </div>
      <button id="submit-btn" type="submit">Sign in</button>
    </form>`,
    `let mode = "signin";
    const tabSignin = document.getElementById("tab-signin");
    const tabSignup = document.getElementById("tab-signup");
    const tabSso = document.getElementById("tab-sso");
    const nameWrap = document.getElementById("name-wrap");
    const passwordWrap = document.getElementById("password-wrap");
    const providerWrap = document.getElementById("provider-wrap");
    const nameInput = document.getElementById("name");
    const passwordInput = document.getElementById("password");
    const providerInput = document.getElementById("provider-id");
    const submitBtn = document.getElementById("submit-btn");
    const errorBox = document.getElementById("error");
    const form = document.getElementById("auth-form");
    const existingBox = document.getElementById("existing-session");
    const existingEmail = document.getElementById("existing-email");
    const signoutExistingBtn = document.getElementById("signout-existing-btn");
    const urlParams = new URLSearchParams(window.location.search);
    const rawRedirect = urlParams.get("redirect");
    const safeRedirect =
      rawRedirect && rawRedirect.startsWith("/") && !rawRedirect.startsWith("//")
        ? rawRedirect
        : "";
    const oauthQuery =
      !safeRedirect && window.location.search ? window.location.search.slice(1) : "";

    fetch("/api/auth/get-session", { credentials: "same-origin" })
      .then((res) => res.json())
      .then((data) => {
        if (data && data.user) {
          existingEmail.textContent = data.user.email;
          existingBox.classList.remove("hidden");
        }
      })
      .catch(() => {});

    signoutExistingBtn.addEventListener("click", async () => {
      errorBox.style.display = "none";
      const ok = await signOutSession();
      if (!ok) {
        errorBox.textContent = "Could not sign out cleanly. Please refresh and try again.";
        errorBox.style.display = "block";
        return;
      }
      existingBox.classList.add("hidden");
    });

    function setMode(next) {
      mode = next;
      errorBox.style.display = "none";
      const isSignup = mode === "signup";
      const isSso = mode === "sso";
      tabSignin.classList.toggle("active", mode === "signin");
      tabSignup.classList.toggle("active", isSignup);
      tabSso.classList.toggle("active", isSso);
      nameWrap.classList.toggle("hidden", !isSignup);
      passwordWrap.classList.toggle("hidden", isSso);
      providerWrap.classList.toggle("hidden", !isSso);
      nameInput.required = isSignup;
      passwordInput.required = !isSso;
      passwordInput.autocomplete = isSignup ? "new-password" : "current-password";
      submitBtn.textContent = isSso
        ? "Continue with Company SSO"
        : isSignup
          ? "Create account"
          : "Sign in";
    }

    tabSignin.addEventListener("click", () => setMode("signin"));
    tabSignup.addEventListener("click", () => setMode("signup"));
    tabSso.addEventListener("click", () => setMode("sso"));

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      errorBox.style.display = "none";
      submitBtn.disabled = true;

      const email = document.getElementById("email").value.trim();
      const password = passwordInput.value;
      const endpoint = mode === "sso"
        ? "/api/auth/sign-in/sso"
        : mode === "signup"
          ? "/api/auth/sign-up/email"
          : "/api/auth/sign-in/email";
      const payload = mode === "sso"
        ? {
            email,
            ...(providerInput.value.trim() ? { providerId: providerInput.value.trim() } : {}),
            callbackURL: oauthQuery ? "/api/auth/oauth2/authorize?" + oauthQuery : "/login",
          }
        : mode === "signup"
          ? { name: nameInput.value.trim(), email, password }
          : { email, password };
      if (oauthQuery) payload.oauth_query = oauthQuery;

      try {
        const res = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          credentials: "same-origin",
          body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          errorBox.textContent = data.message || data.error_description || data.error || "Sign-in failed.";
          errorBox.style.display = "block";
          submitBtn.disabled = false;
          return;
        }
        if (safeRedirect) {
          window.location.href = safeRedirect;
          return;
        }
        if (data.url) {
          window.location.href = data.url;
          return;
        }
        if (oauthQuery) {
          window.location.href = "/api/auth/oauth2/authorize?" + oauthQuery;
          return;
        }
        errorBox.style.display = "none";
        const main = document.querySelector("main");
        const heading = document.createElement("h1");
        heading.textContent = "Signed in";
        const msg = document.createElement("p");
        msg.className = "sub";
        msg.textContent = "You are signed in as " + email + ". You can now connect this server from Claude or ChatGPT.";
        const signOutBtn = document.createElement("button");
        signOutBtn.type = "button";
        signOutBtn.className = "secondary";
        signOutBtn.textContent = "Sign out";
        signOutBtn.addEventListener("click", async () => {
          const ok = await signOutSession();
          if (!ok) {
            msg.textContent = "Could not sign out cleanly. Please refresh the page and retry.";
            return;
          }
          window.location.reload();
        });
        main.replaceChildren(heading, msg, signOutBtn);
      } catch {
        errorBox.textContent = "Network error while signing in. Please try again.";
        errorBox.style.display = "block";
        submitBtn.disabled = false;
      }
    });`,
  );
}

export function renderSelectCompanyPage(): Response {
  return renderHtmlPage(
    "Choose Company",
    `<h1>Choose Company</h1>
    <p class="sub">Select which workspace this AI connector can access, or switch to a different account.</p>
    <div id="error" class="error" role="alert"></div>
    <div class="info">
      <div><strong>Signed in as:</strong> <span id="user-email">Checking session…</span></div>
    </div>
    <div id="org-list" class="org-list"></div>
    <button id="continue-btn" type="button" disabled>Continue with selected company</button>
    <button id="switch-account-btn" type="button" class="secondary">Switch account / Sign in with SSO</button>

    <div class="divider">
      <button id="toggle-create-btn" type="button" class="secondary">+ Create another company</button>
      <form id="create-org-form" class="hidden" style="margin-top:0.85rem">
        <label for="new-org-name">Company name</label>
        <input id="new-org-name" type="text" required minlength="2" maxlength="80" placeholder="Acme Wholesale" />
        <button id="create-org-btn" type="submit">Create & select company</button>
      </form>
    </div>`,
    `const oauthQuery = window.location.search ? window.location.search.slice(1) : "";
    const errorBox = document.getElementById("error");
    const orgList = document.getElementById("org-list");
    const continueBtn = document.getElementById("continue-btn");
    const switchAccountBtn = document.getElementById("switch-account-btn");
    const toggleCreateBtn = document.getElementById("toggle-create-btn");
    const createOrgForm = document.getElementById("create-org-form");
    const createOrgBtn = document.getElementById("create-org-btn");
    let selectedOrgId = "";

    function showError(msg) {
      errorBox.textContent = msg;
      errorBox.style.display = "block";
    }

    async function loadSessionAndOrgs() {
      try {
        const [sessionRes, orgsRes] = await Promise.all([
          fetch("/api/auth/get-session", { credentials: "same-origin" }),
          fetch("/api/auth/organization/list", { credentials: "same-origin" }),
        ]);
        const sessionData = await sessionRes.json().catch(() => null);
        if (!sessionData || !sessionData.user) {
          window.location.href = "/login" + window.location.search;
          return;
        }
        document.getElementById("user-email").textContent = sessionData.user.email;

        if (!orgsRes.ok) {
          const err = await orgsRes.json().catch(() => ({}));
          showError(err.message || "Unable to load your companies. Please try again.");
          return;
        }

        const orgs = await orgsRes.json().catch(() => []);
        const list = Array.isArray(orgs) ? orgs : (orgs && Array.isArray(orgs.organizations) ? orgs.organizations : []);
        const activeId = sessionData.session && sessionData.session.activeOrganizationId;
        const validActive = list.some((org) => org && org.id === activeId);
        selectedOrgId = validActive ? activeId : ((list[0] && list[0].id) || "");

        orgList.replaceChildren();
        if (list.length === 0) {
          const empty = document.createElement("p");
          empty.className = "sub";
          empty.textContent = "No companies found yet. Create a company below to continue.";
          orgList.appendChild(empty);
          continueBtn.disabled = true;
          return;
        }

        for (const org of list) {
          const label = document.createElement("label");
          label.className = "org-option";
          const radio = document.createElement("input");
          radio.type = "radio";
          radio.name = "organization";
          radio.value = org.id;
          radio.checked = org.id === selectedOrgId;
          radio.addEventListener("change", () => {
            selectedOrgId = org.id;
            continueBtn.disabled = false;
          });
          const textWrap = document.createElement("div");
          const nameEl = document.createElement("div");
          nameEl.className = "org-name";
          nameEl.textContent = org.name;
          const slugEl = document.createElement("div");
          slugEl.className = "org-slug";
          slugEl.textContent = org.slug;
          textWrap.appendChild(nameEl);
          textWrap.appendChild(slugEl);
          label.appendChild(radio);
          label.appendChild(textWrap);
          orgList.appendChild(label);
        }
        continueBtn.disabled = !selectedOrgId;
      } catch {
        showError("Unable to load your companies. Please try again.");
      }
    }

    async function continueWithOrg(orgId) {
      errorBox.style.display = "none";
      continueBtn.disabled = true;
      try {
        const setRes = await fetch("/api/auth/organization/set-active", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({ organizationId: orgId }),
        });
        if (!setRes.ok) {
          const err = await setRes.json().catch(() => ({}));
          showError(err.message || "Could not select company.");
          continueBtn.disabled = false;
          return;
        }

        const contRes = await fetch("/api/auth/oauth2/continue", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({
            postLogin: true,
            oauth_query: oauthQuery || undefined,
          }),
        });
        const contData = await contRes.json().catch(() => ({}));
        if (!contRes.ok) {
          showError(contData.message || contData.error_description || contData.error || "Could not continue authorization.");
          continueBtn.disabled = false;
          return;
        }
        if (contData.url) {
          window.location.href = contData.url;
        }
      } catch {
        showError("Network error while continuing.");
        continueBtn.disabled = false;
      }
    }

    continueBtn.addEventListener("click", () => {
      if (selectedOrgId) continueWithOrg(selectedOrgId);
    });

    switchAccountBtn.addEventListener("click", async () => {
      switchAccountBtn.disabled = true;
      errorBox.style.display = "none";
      const ok = await signOutSession();
      if (!ok) {
        showError("Could not sign out of your current session. Please retry.");
        switchAccountBtn.disabled = false;
        return;
      }
      window.location.href = "/login" + window.location.search;
    });

    toggleCreateBtn.addEventListener("click", () => {
      createOrgForm.classList.toggle("hidden");
    });

    createOrgForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      errorBox.style.display = "none";
      createOrgBtn.disabled = true;
      const name = document.getElementById("new-org-name").value.trim();
      const slug = (name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "company") + "-" + Math.random().toString(36).slice(2, 8);
      try {
        const res = await fetch("/api/auth/organization/create", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({ name, slug }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.id) {
          showError(data.message || "Could not create company.");
          createOrgBtn.disabled = false;
          return;
        }
        await continueWithOrg(data.id);
      } catch {
        showError("Network error creating company.");
        createOrgBtn.disabled = false;
      }
    });

    loadSessionAndOrgs();`,
  );
}

export function renderConsentPage(): Response {
  return renderHtmlPage(
    "Authorize Access",
    `<h1>Authorize MCP Access</h1>
    <p class="sub">An AI application is requesting access to your Stockroom Sales account.</p>
    <div id="error" class="error" role="alert"></div>
    <div class="info">
      <div><strong>Signed in as:</strong> <span id="user-email">Checking session…</span></div>
      <div style="margin-top:0.5rem"><strong>Company:</strong> <span id="active-org">Checking…</span></div>
      <div style="margin-top:0.5rem"><strong>Client:</strong> <span id="client-id">-</span></div>
      <div style="margin-top:0.5rem"><strong>Requested scopes:</strong> <span id="scopes">-</span></div>
      <div style="margin-top:0.5rem"><strong>Permissions:</strong> Read your Stockroom company sales data (and list members if you are an admin).</div>
    </div>
    <button id="approve-btn" type="button" disabled>Approve access</button>
    <button id="deny-btn" type="button" class="secondary">Deny</button>
    <button id="switch-btn" type="button" class="secondary">Switch account / Sign out</button>`,
    `const params = new URLSearchParams(window.location.search);
    const urlParams = new URLSearchParams(window.location.search);
    const rawRedirect = urlParams.get("redirect");
    const safeRedirect =
      rawRedirect && rawRedirect.startsWith("/") && !rawRedirect.startsWith("//")
        ? rawRedirect
        : "";
    const oauthQuery =
      !safeRedirect && window.location.search ? window.location.search.slice(1) : "";
    const errorBox = document.getElementById("error");
    const approveBtn = document.getElementById("approve-btn");
    const denyBtn = document.getElementById("deny-btn");
    const switchBtn = document.getElementById("switch-btn");

    document.getElementById("client-id").textContent = params.get("client_id") || "(unknown)";
    document.getElementById("scopes").textContent = params.get("scope") || "default";

    function showConsentError(msg) {
      errorBox.textContent = msg;
      errorBox.style.display = "block";
    }

    async function verifySessionAndCompany() {
      approveBtn.disabled = true;
      errorBox.style.display = "none";
      try {
        const [sessionRes, orgsRes] = await Promise.all([
          fetch("/api/auth/get-session", { credentials: "same-origin" }),
          fetch("/api/auth/organization/list", { credentials: "same-origin" }),
        ]);
        if (!sessionRes.ok) {
          showConsentError("Unable to verify your signed-in session. Please retry or sign in again.");
          return;
        }
        const sessionData = await sessionRes.json().catch(() => null);
        if (!sessionData || !sessionData.user) {
          window.location.href = "/login" + window.location.search;
          return;
        }
        document.getElementById("user-email").textContent = sessionData.user.email;

        if (!orgsRes.ok) {
          showConsentError("Unable to verify your selected company. Please choose a company or retry.");
          return;
        }
        const orgs = await orgsRes.json().catch(() => []);
        const list = Array.isArray(orgs) ? orgs : (orgs && Array.isArray(orgs.organizations) ? orgs.organizations : []);
        const activeId = sessionData.session && sessionData.session.activeOrganizationId;
        const activeOrg = list.find((o) => o && o.id === activeId);
        if (!activeOrg) {
          document.getElementById("active-org").textContent = "(no company selected)";
          showConsentError("No valid active company is selected for this authorization. Return to company selection.");
          return;
        }
        document.getElementById("active-org").textContent = activeOrg.name;
        approveBtn.disabled = false;
      } catch {
        document.getElementById("user-email").textContent = "Unable to verify session";
        showConsentError("Network error verifying your session and company. Please refresh and retry.");
      }
    }
    verifySessionAndCompany();

    async function submitConsent(accept) {
      errorBox.style.display = "none";
      approveBtn.disabled = true;
      denyBtn.disabled = true;
      try {
        const res = await fetch("/api/auth/oauth2/consent", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({
            accept,
            oauth_query: oauthQuery || undefined,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          errorBox.textContent = data.message || data.error_description || data.error || "Consent request failed.";
          errorBox.style.display = "block";
          approveBtn.disabled = false;
          denyBtn.disabled = false;
          return;
        }
        if (data.url) {
          window.location.href = data.url;
        }
      } catch {
        errorBox.textContent = "Network error submitting consent.";
        errorBox.style.display = "block";
        approveBtn.disabled = false;
        denyBtn.disabled = false;
      }
    }

    approveBtn.addEventListener("click", () => submitConsent(true));
    denyBtn.addEventListener("click", () => submitConsent(false));
    switchBtn.addEventListener("click", async () => {
      switchBtn.disabled = true;
      errorBox.style.display = "none";
      const ok = await signOutSession();
      if (!ok) {
        showConsentError("Could not sign out of your current session. Please retry.");
        switchBtn.disabled = false;
        return;
      }
      window.location.href = "/login" + window.location.search;
    });`,
  );
}

export function renderAcceptInvitationPage(): Response {
  return renderHtmlPage(
    "Accept Invitation",
    `
      <h1>Accept Company Invitation</h1>
      <p class="sub">Sign in with the invited email address to join the company.</p>
      <div id="error" class="error"></div>
      <div id="info" class="info">Loading invitation details...</div>
      <button id="accept-btn" type="button" disabled>Accept Invitation</button>
      <button id="login-btn" type="button" class="secondary hidden">Sign In First</button>
    `,
    `
    const params = new URLSearchParams(window.location.search);
    const invitationId = params.get("id") || "";
    const errorBox = document.getElementById("error");
    const infoBox = document.getElementById("info");
    const acceptBtn = document.getElementById("accept-btn");
    const loginBtn = document.getElementById("login-btn");

    function showError(msg) {
      errorBox.textContent = msg;
      errorBox.style.display = "block";
    }

    (async () => {
      if (!invitationId) {
        infoBox.textContent = "Missing invitation id.";
        showError("No invitation id was provided in the URL.");
        return;
      }

      const sessionRes = await fetch("/api/auth/get-session", {
        credentials: "same-origin",
        headers: { Accept: "application/json" },
      });
      const sessionData = await sessionRes.json().catch(() => null);
      const user = sessionData && sessionData.user;

      if (!user) {
        infoBox.textContent = "You are not signed in yet. Sign in with the invited email address first.";
        loginBtn.classList.remove("hidden");
        loginBtn.addEventListener("click", () => {
          window.location.href = "/login?redirect=" + encodeURIComponent(window.location.pathname + window.location.search);
        });
        return;
      }

      infoBox.textContent = "Signed in as " + (user.email || user.id) + ". Click below to accept invitation " + invitationId + ".";
      acceptBtn.disabled = false;
    })();

    acceptBtn.addEventListener("click", async () => {
      acceptBtn.disabled = true;
      errorBox.style.display = "none";
      try {
        const res = await fetch("/api/invitations/accept", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({ invitationId }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          showError(data.error || "Could not accept invitation.");
          acceptBtn.disabled = false;
          return;
        }
        infoBox.textContent = "Joined company " + (data.organizationName || data.organizationId) + " as " + data.role + ". You can now reconnect your MCP client and select this company.";
      } catch {
        showError("Network error accepting invitation.");
        acceptBtn.disabled = false;
      }
    });
    `,
  );
}
