---
title: Security Policy
description: How to report security issues in Fide and how Fide Holdings, Inc. approaches product security.
canonicalPath: /security
heading: Security Policy
lede: Security is a shared responsibility. This policy explains how to report a vulnerability, how we protect Fide-operated services, and how you can secure the environments and providers you connect to Fide.
effectiveDate: "2026-12-04"
lastUpdated: "2026-12-15"
---

# Security Policy

<!-- section: introduction | Introduction -->
## Introduction

This Security Policy describes the vulnerability-reporting process and security practices for the Fide desktop, mobile, and CLI applications, the web application and website at [https://fide.work](https://fide.work), and the optional Fide Connect service operated by Fide Holdings, Inc. (“Fide”, “we”, “our”, or “us”).

Fide connects software running on your devices and in environments you control with coding-agent harnesses, plugins, and providers you choose. The core app and server are open source under the [MIT license](https://github.com/fide/fide/blob/main/LICENSE) at [github.com/fide/fide](https://github.com/fide/fide), alongside the open-source MCP gateway at [github.com/fide/gateway](https://github.com/fide/gateway), so teams can inspect how agents connect to their environments and run the open-source software on their own infrastructure. We secure the software and infrastructure operated by Fide, but we do not control the security of your devices, environments, repositories, networks, credentials, or third-party providers. Please review the shared responsibilities below when assessing risk.

<!-- section: reporting | Reporting security issues -->
## Reporting Security Issues

If you believe you have found a security vulnerability affecting Fide or Fide-operated infrastructure, email [security@fide.work](mailto:security@fide.work). Please do not disclose the issue publicly until we have had a reasonable opportunity to investigate and remediate it.

Please include, when available:

- A description of the issue and its potential impact;
- The affected application, version, URL, endpoint, or component;
- Clear reproduction steps or a minimal proof of concept;
- Relevant logs, screenshots, or request and response details with secrets removed; and
- Your preferred contact information and whether you want public credit.

We aim to acknowledge complete reports within one business day, keep reporters informed of material progress, and coordinate disclosure after a fix is available. Resolution time varies with severity, complexity, and dependencies on third parties.

<!-- section: safe-harbor | Responsible research and safe harbor -->
## Responsible Research and Safe Harbor

We support good-faith security research. If you make a genuine effort to comply with this policy, avoid harm, respect privacy, and report findings promptly, we will treat your research as authorized and will not initiate legal action against you for accidental, good-faith violations of this policy. If a third party initiates legal action concerning compliant research, we will make our authorization known where appropriate.

To remain within this safe harbor, you must:

- Test only accounts, data, and systems you own or have explicit permission to test;
- Stop and report immediately if you encounter personal, confidential, or production data;
- Access only the minimum information needed to demonstrate the issue;
- Avoid disrupting availability, degrading performance, or damaging or deleting data;
- Not use social engineering, phishing, physical attacks, or denial-of-service testing;
- Not test third-party services or infrastructure outside Fide's control; and
- Give us reasonable time to address the issue before public disclosure.

This safe harbor does not authorize violations of law or activity outside the scope of this policy. Vulnerability rewards are not guaranteed and, if offered, are determined by Fide Holdings, Inc. in its discretion.

<!-- section: practices | Our security practices -->
## Our Security Practices

We use administrative, technical, and organizational safeguards designed for the nature of Fide and the information processed by Fide-operated services. These practices include:

- **Data minimization.** Fide is designed so coding-session content, model provider keys, and environment plugin secrets remain between your clients, your environment, and the harnesses and providers you configure. When you enable optional Fide Connect features such as cloud sandboxes or workspace apps, accounts, and MCP connections, we store only the workspace configuration and encrypted credentials needed to operate those features.
- **Encrypted transport.** Fide-operated network services use encrypted transport. Supported connection flows use scoped credentials and security controls designed to reduce unauthorized reuse.
- **Credential protection.** Environment plugin secrets stay on your host using platform-provided protected storage where supported. Optional Fide Connect workspace app accounts and sandbox hosting credentials are encrypted at rest, scoped through per-user MCP connections, and never passed into model prompts or tool calls. You can revoke individual connected clients or entire connections at any time. We design operational logging to avoid collecting secrets that are not needed to operate or troubleshoot our services.
- **Access controls.** Access to production systems and operational data is limited according to job responsibilities and protected using authentication and authorization controls.
- **Maintenance and monitoring.** We monitor Fide-operated services for reliability and security events, review dependencies, and deploy updates and mitigations as appropriate.
- **Established providers.** We use specialized providers for services such as authentication, hosting, and application distribution and evaluate the controls relevant to their role.

No system is completely secure. These practices reduce risk but do not guarantee that the website or services will be free from vulnerabilities or unauthorized access.

<!-- section: responsibilities | Your responsibilities -->
## Your Responsibilities

Because you control much of the Fide execution path, you play an important role in securing it. You are responsible for:

- Keeping Fide, your operating systems, and connected tools up to date;
- Securing your devices, repositories, environments, networks, and backups;
- Protecting account, provider, repository, plugin, and environment credentials;
- Using multi-factor authentication where your identity and coding-agent providers support it;
- Granting providers, plugins, and integrations only the permissions they need;
- Reviewing commands, source changes, and other agent output before applying or executing it;
- Removing lost or unused devices and revoking credentials you believe may be compromised; and
- Following the security policies of your selected harnesses, providers, and infrastructure.

Do not send passwords, API keys, access tokens, or private keys in a vulnerability report. Revoke any secret that may have been exposed before sharing sanitized evidence with us.

<!-- section: updates | Updates to this policy -->
## Updates to This Policy

We may update this Security Policy as Fide, our infrastructure, and security practices evolve. We will post revisions at this URL and update the dates above. Material changes to the vulnerability-reporting process or safe-harbor terms will apply prospectively.

<!-- section: contact | Contact us -->
## Contact Us

Report security issues or ask security-related questions at [security@fide.work](mailto:security@fide.work).

For general legal or privacy questions, contact [legal@fide.work](mailto:legal@fide.work).

> Fide Holdings, Inc.\
> Address: 16192 Coastal Highway Lewes, DE 19958\
> Security: [security@fide.work](mailto:security@fide.work)
