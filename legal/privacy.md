---
title: Privacy Policy
description: How Fide Holdings, Inc. handles information when you use Fide, Fide Connect, and fide.work.
canonicalPath: /privacy
heading: Privacy Policy
lede: This Privacy Policy describes how Fide Holdings, Inc. collects, uses, and shares personal information when you use the Fide desktop, mobile, CLI, and hosted web applications, visit fide.work, or use the optional Fide Connect service.
effectiveDate: "2026-12-11"
lastUpdated: "2026-12-11"
---

# Privacy Policy

<!-- section: introduction | Introduction -->
## Introduction

This Privacy Policy (the “Policy”) describes how Fide Holdings, Inc. (the “Company,” “Fide,” “we,” “our,” or “us”) collects, uses, and shares personal information when you use the Fide desktop, mobile, and CLI applications, the hosted Fide web application at [https://fide.work](https://fide.work), or the optional Fide Connect service, including workspaces and shared environments (together, the “Services”), or visit the Fide website at [https://fide.work](https://fide.work) (the “Site”). This Policy applies to personal information we collect through the Site and the Services, as well as personal information you provide to us directly.

By using the Site or the Services, you acknowledge the practices described in this Policy. If you do not agree with this Policy, please do not use the Site or the Services. This Policy does not govern third-party coding agents, artificial-intelligence providers, identity providers, plugins, sandbox hosting accounts, or environments that you choose to connect to Fide; those third parties process information under their own terms and privacy policies.

<!-- section: information | Personal information we collect -->
## Personal Information We Collect

We collect personal information about you in different ways depending on how you use Fide and which optional features you enable.

> **What stays in your environment vs. Fide Connect.** Your source code, repository files, coding-agent credentials, and conversation history stay in the environments you run (your local machine, remote server, or connected sandbox host). When you use Fide Connect, Fide relays encrypted traffic between your clients and environments in transit and does not store your repository files or thread transcripts on our servers (other than optional held webhooks stored for up to 24 hours when you enable that feature).

### Personal Information From Users of Fide

When you use Fide, we may collect the following categories of personal information:

- **Account and workspace information.** If you create or sign in to a Fide account, we collect identifiers and profile information such as your name, email address, user ID, sign-in method, and authentication credentials or tokens. If you create, join, or invite others to a workspace, we also process workspace names, avatars, membership records, roles, invitation emails, and sharing settings.
- **Environment and device information.** If you enable Fide Connect, we process information needed to connect and secure your environments and devices, including identifiers, labels you assign, public keys, connection endpoints, credential hashes, connection status, app and operating-system versions, and notification preferences. If you connect your own cloud sandbox hosting account, we store the connection credentials and provisioning metadata needed to start, pause, and reach your sandboxes.
- **Agent activity and notifications.** If you enable notifications or Live Activities, we process push tokens and limited activity information needed to provide those features, such as project and thread titles, model name, status, and activity headline.
- **Product usage data.** By default, Fide sends pseudonymous product usage data to our ingest proxy at `ingest.fide.work`, such as which provider and model a turn used, whether it succeeded, and your app version and operating system. Events are linked to a hashed random install ID, hashed random IDs of the devices that connect to it, and, when you are signed in to Fide Connect, a hashed account ID. Production cloud sandboxes also send this pseudonymous usage data by default. Our ingest proxy strips cookies before forwarding batches to PostHog. We use this data to improve the product. You can turn this off for local desktop and server installs at any time; see “Product Usage Data” under Your Choices below.
- **Relay connection diagnostics.** When you connect through Fide Connect, Fide sends scrubbed connection traces containing step timings, error types, an app-session ID, and the app version. These traces never include your threads, prompts, source code, or authorization headers. Desktop apps and self-hosted servers honor your telemetry opt-out; hosted web Connect sessions at `fide.work` send these scrubbed relay traces whenever Fide Connect is used.
- **Agent feedback reports.** If you turn on Agent feedback in Settings, coding agents can send us reports about problems with Fide. A report you approve contains what the agent expected, what happened, any workaround, an outline of the turn without its text, and, only if you choose to include it, up to 16 KB of the conversation. In Automatic mode, reports sent without your review contain only the kind of problem and the tool or command name. File paths, usernames, hostnames, git remotes, and secret-like strings are removed before a report is saved, and reports are sent under a one-off ID unlinked from your install ID.
- **Held webhooks.** If you turn on holding webhooks while your environment is offline, Fide Connect stores incoming webhook requests to your scheduled tasks, including their headers and body, for up to 24 hours so they can be delivered when the environment reconnects.
- **Mobile crash reports and diagnostics.** By default, the mobile app sends crash and error reports, which contain the error message, stack trace, app version, and device model and operating-system version, along with startup timings, under a random ID for the install. It also sends connection traces when it connects through Fide Connect, which contain step timings, error types, an app-session ID, and the app version. These never include your threads, prompts, or code. You can turn each off; see “Product Usage Data” under Your Choices below.
- **Billing information.** If you subscribe to a paid Fide plan, our payment processor collects and processes your payment method, billing address, and transaction records. Fide receives subscription status and limited billing metadata, not full payment card numbers.
- **Information you provide to us.** We collect information that you choose to provide when you request support, send feedback, or otherwise communicate with us.

### Personal Information From Users of Our Site Generally

When you visit the Site or use online portions of the Services, we and our service providers may automatically log online identifiers and internet-activity information, including your Internet Protocol (IP) address, device and operating-system type, browser or app type and version, pages viewed, access times, request timestamps, connection events, latency, error details, and diagnostic traces. The amount of information we collect depends on the Services you use and your device and browser settings.

We use operational and diagnostic information to provide, secure, maintain, and troubleshoot the Services, not for targeted advertising.

### Information We Get From Others

We may receive personal information from service providers that help us operate the Services, such as authentication and identity providers, payment processors, app stores, device-platform providers, and coding-agent providers you choose to use. We may combine this information with information we collect through the Site and the Services.

### Cookies and Local Storage

The Site and online portions of the Services may use cookies or similar technologies to operate essential features, maintain sessions, remember preferences, and understand whether the Services are functioning correctly. Fide also stores connection settings, credentials, preferences, drafts, suggested messages, and cached thread, file, branch, and server metadata on your device or in the environments you run. Credentials and session tokens use platform-provided protected storage where supported. Information stored only on your device or environment is not collected by Fide unless it is transmitted as part of a feature you use.

### Device Permissions

- **Camera.** Used when you choose to scan a pairing QR code. Camera frames are processed on your device.
- **Photos and files.** Items you select are accessed only to preview them or attach them to a request you initiate.
- **Microphone.** Used only when you choose to dictate with voice input. Audio is transcribed on your device, on an environment you connect, or by a transcription provider you configure.
- **Notifications.** Used only if you enable agent-status notifications or Live Activities.
- **Local network.** Used to discover or connect to Fide environments accessible from your machine over the network.

<!-- section: uses | How we use your personal information -->
## How We Use Your Personal Information

Subject to this Policy and applicable terms governing third-party applications and services, we may use personal information for the following purposes:

- To establish and verify your identity and authenticate your account;
- To operate workspaces, link and protect devices and environments, and deliver optional notifications;
- To process and fulfill requests and subscriptions you make through the Services;
- To provide customer service and respond to support requests and feedback;
- To send transactional emails, such as sign-in verification, workspace invitations, and service notices;
- To monitor reliability, prevent abuse, and investigate security incidents;
- To comply with applicable law and enforce the terms governing the Services; and
- To analyze and improve Fide using product usage data and aggregated, de-identified, or other anonymous operational information.

### Training of AI Models

We do not use your personal information, source code, prompts, or agent responses to train artificial-intelligence models.

### Compliance and Protection

We may use personal information to:

- Comply with applicable laws, lawful requests, and legal process;
- Protect the rights, privacy, safety, and property of Fide, our users, and others;
- Audit our internal processes for legal, contractual, and policy compliance;
- Enforce the terms and conditions that govern the Site and the Services; and
- Prevent, identify, investigate, and deter fraudulent, harmful, unauthorized, unethical, or illegal activity, including cyberattacks and identity theft.

We may also use personal information for other purposes consistent with this Policy or explained to you when we collect the information.

<!-- section: sharing | How we share your personal information -->
## How We Share Your Personal Information

We may disclose the categories of personal information described above to the following categories of third parties:

### Providers, Plugins, and Hosting Accounts You Choose

At your direction, prompts, files, and related content are sent to coding agents, artificial-intelligence providers, plugins, MCP servers, and cloud sandbox hosting accounts that you configure or connect. Because you bring and configure your own coding-agent harnesses, model providers, plugins, and hosting accounts, the applicable third parties vary. Those providers process information under their own terms and privacy policies.

### Workspace Members

If you join a workspace or share an environment with workspace members, your profile name, email address, role, and activity on shared environments (such as shared threads or suggested messages) are visible to other authorized members of that workspace.

### Third-Party Service Providers

We use third-party service providers to help provide the Services and operate our business. Depending on the features you use, these providers may include:

- **Convex** *(Convex, Inc.)*.\
  We use Convex to host our application backend, authentication, workspaces, and control-plane data.\
  Privacy policy: [https://www.convex.dev/legal/privacy](https://www.convex.dev/legal/privacy).
- **Cloudflare** *(Cloudflare, Inc.)*.\
  We use Cloudflare for networking, Fide Connect relay infrastructure, hosted web and Site delivery, release distribution, and our telemetry ingest proxy (`ingest.fide.work`).\
  Privacy policy: [https://www.cloudflare.com/policies/privacy/](https://www.cloudflare.com/policies/privacy/).
- **Neon** *(Neon, Inc.)*.\
  We use Neon to host the PostgreSQL database that supports Fide Connect.\
  Privacy policy: [https://neon.com/privacy-policy](https://neon.com/privacy-policy).
- **PostHog** *(PostHog, Inc.)*.\
  We use PostHog US Cloud to receive and analyze pseudonymous product usage data and opt-in Agent feedback forwarded through `ingest.fide.work`.\
  Privacy policy: [https://posthog.com/privacy](https://posthog.com/privacy).
- **Axiom** *(Axiom, Inc.)*.\
  We use Axiom for operational and relay connection diagnostics that help us maintain and troubleshoot the Services.\
  Privacy policy: [https://axiom.co/docs/legal/privacy](https://axiom.co/docs/legal/privacy).
- **Resend** *(Plus Five Five, Inc.)*.\
  We use Resend to send transactional emails, such as account verification, workspace invitations, and service notices.\
  Privacy policy: [https://resend.com/legal/privacy-policy](https://resend.com/legal/privacy-policy).
- **Stripe** *(Stripe, Inc.)*.\
  We use Stripe to process payments and manage billing for paid plans.\
  Privacy policy: [https://stripe.com/privacy](https://stripe.com/privacy).
- **Expo** *(650 Industries, Inc.)*.\
  We use Expo for application updates and related mobile-app services.\
  Privacy policy: [https://expo.dev/privacy](https://expo.dev/privacy).
- **Apple** *(Apple Inc.)*.\
  We use Apple services for app signing, notarization, distribution, optional authentication, and platform notifications.\
  Privacy policy: [https://www.apple.com/legal/privacy/](https://www.apple.com/legal/privacy/).
- **Google** *(Google LLC)*.\
  We use Google services for app distribution, optional authentication, and Android notifications.\
  Privacy policy: [https://policies.google.com/privacy](https://policies.google.com/privacy).

These providers process information for us under their own contractual and privacy obligations.

### Affiliates and Professional Advisors

We may share personal information with our affiliates for purposes consistent with this Policy and with lawyers, accountants, bankers, and other professional advisors in the course of the services they provide to us.

### Corporate Restructuring

We may share some or all personal information in connection with or during negotiation of a merger, financing, acquisition, reorganization, bankruptcy, dissolution, sale of assets, or similar transaction. If another company acquires Fide or its assets, that company may possess the personal information collected by us and assume the rights and obligations described in this Policy.

### Legal and Safety Disclosures

We may disclose personal information if we believe in good faith that disclosure is necessary to comply with law or legal process; protect or defend the rights, property, or safety of Fide, users of the Site or the Services, or others; investigate or prevent fraud, abuse, or unlawful activity; or enforce this Policy and the terms governing the Services. We may also share personal information at your direction, with your consent, or as described to you when the information is collected.

### No Sale of Personal Information

We do not sell your personal information or share it for cross-context behavioral or targeted advertising.

### Third-Party Websites and Services

The Site and the Services may contain links to third-party websites or services. When you follow a third-party link or connect a third-party service, that third party may collect personal information from you. We do not control and are not responsible for the privacy practices or content of third parties.

<!-- section: choices | Your choices regarding your personal information -->
## Your Choices Regarding Your Personal Information

### Account and Connection Choices

You may use local or direct connections without signing in to a Fide account. You can disconnect environments, leave workspaces, sign out, disable optional notifications and Live Activities, and clear local caches from Settings. You can grant or revoke camera, microphone, photo, local-network, and notification permissions in your device settings.

### Product Usage Data

To stop sending product usage data and Fide Connect diagnostic traces from the desktop app or server, set the environment variable `FIDE_TELEMETRY_ENABLED=false` or `DO_NOT_TRACK=1` where Fide runs, for example in your shell profile (or in `service.env` for background services), and restart Fide. You can also stop OpenTelemetry diagnostic exports alone with `FIDE_OTEL_SDK_DISABLED=true`. Administrators can turn telemetry off with a managed policy. Hosted web Connect sessions at `fide.work` and Fide-launched production cloud sandboxes do not currently provide a per-session opt-out for scrubbed relay traces or pseudonymous product usage events.

In the mobile app, turn off **Send crash reports** and **Send connection traces** under **Settings → About Fide → Diagnostics**.

Agent feedback is off unless you turn it on, and you can turn it off again under **Settings → Labs → Agent feedback**. Holding webhooks while offline is off unless you turn it on under **Settings → Sharing & access**.

### Cookies and Local Data

You can use your browser settings to stop accepting or to delete cookies, although some portions of the Site or the Services may not function correctly as a result. Information stored only on your device remains there until you clear it, remove the relevant connection, or uninstall the app. The mobile app provides cache controls under **Settings → App → Client Storage**.

### Retention and Deletion

We retain account, workspace, environment-link, device-registration, notification, billing, and security information while your account or the relevant feature is active and for as long as reasonably necessary to provide the Services, protect them from abuse, comply with law, and resolve disputes. Operational diagnostic traces in Axiom are configured to expire after 30 days. Some records may remain longer in backups or where retention is required for security, fraud prevention, or legal compliance.

To request deletion of your Fide account and associated Fide Connect data, email [privacy@fide.work](mailto:privacy@fide.work) from the email address associated with your account. We may need to verify your identity. Deleting a Fide account does not delete information held by an environment, sandbox hosting account, or coding-agent provider you control; contact those providers or delete that information directly.

### Your Privacy Rights

Depending on where you live, you may have rights to request access to, correction of, deletion of, or a portable copy of your personal information, or to restrict or object to certain processing. You may also have the right to appeal our response or complain to a data-protection authority. We will honor applicable rights after verifying your request.

<!-- section: security | Security of your personal information -->
## Security of Your Personal Information

Fide is committed to protecting the security of your personal information. We use administrative, technical, and organizational safeguards designed to protect personal information from unauthorized access, use, or disclosure. These safeguards include encrypted network transport, scoped and proof-bound access tokens for supported connection flows, protected credential storage, and redaction of authorization headers from relay diagnostics. See our [Security Policy](./security.md) for more details.

No method of transmission over the Internet or method of electronic storage is completely secure. While we use reasonable efforts to protect personal information, we cannot guarantee its absolute security. You are responsible for securing the environments, coding-agent accounts, sandbox hosting accounts, credentials, and networks that you connect to Fide.

<!-- section: international | International users -->
## International Users

The Site and the Services are provided from the United States and are governed by United States law. If you use the Site or the Services from outside the United States, your personal information may be transferred to and processed in the United States and other countries where we or our service providers operate. Where required, we use lawful safeguards for international transfers of personal information.

<!-- section: children | Children -->
## Children

The Site and the Services are not intended for children under 13 years of age, and you must be at least 13 years old to use them. We do not knowingly collect, use, or disclose personal information from children under 13. If you believe a child under 13 has provided us with personal information, please contact us so that we can take appropriate action.

<!-- section: do-not-track | Do Not Track -->
## Do Not Track

We currently do not respond to browser “Do Not Track” signals. The Fide desktop app and server honor the `DO_NOT_TRACK=1` environment variable, which turns off product usage data and Fide Connect diagnostic traces. Fide does not use personal information for cross-context behavioral or targeted advertising.

<!-- section: updates | Updates to this Privacy Policy -->
## Updates to This Privacy Policy

We reserve the right to update this Policy from time to time. If we make material changes, we will post the revised Policy at this URL, update the “Last Updated” and “Effective Date” above, and provide any additional notice required by law. Except as otherwise indicated, changes become effective when the revised Policy is posted.

<!-- section: contact | Contact us -->
## Contact Us

If you have questions about this Policy or wish to make a privacy or deletion request, please contact us at:

> **Fide Holdings, Inc.**\
> 16192 Coastal Highway\
> Lewes, DE 19958\
> United States\
> Email: [privacy@fide.work](mailto:privacy@fide.work)
