// Adapted from Executor's dashboard setup guides. See LICENSE in this directory.
import { type ComponentType, type ReactNode, type SVGProps } from "react";
import { PlugIcon } from "lucide-react";
import { T3Wordmark } from "~/components/T3Wordmark";
import { Button } from "~/components/ui/button";
import type { setupCommands } from "./setupCommands";
import {
  ChatGptLogo,
  ClaudeLogo,
  CodexLogo,
  DevinLogo,
  GrokLogo,
  MuseLogo,
  OpenCodeLogo,
} from "./assistantLogos.tsx";

import claudeScreenshot from "./assistant-screenshots/claude.webp";
import chatgptScreenshot from "./assistant-screenshots/chatgpt.webp";
import devinScreenshot from "./assistant-screenshots/devin.webp";
import grokScreenshot from "./assistant-screenshots/grok.webp";
import museScreenshot from "./assistant-screenshots/muse.webp";

interface AssistantGuide {
  readonly name: string;
  readonly logo: ComponentType<SVGProps<SVGSVGElement>>;
  readonly method: string;
  readonly link?: { readonly href: string; readonly label: string };
  readonly steps: readonly ReactNode[];
  readonly screenshot?: {
    readonly src: string;
    readonly alt: string;
    readonly caption: string;
    readonly width: number;
    readonly height: number;
  };
  readonly note?: ReactNode;
}

const Ui = ({ children }: { readonly children: ReactNode }) => (
  <span className="font-medium text-foreground">{children}</span>
);

const Path = ({ items }: { readonly items: readonly string[] }) => (
  <span className="font-medium text-foreground">
    {items.map((item, index) => (
      <span key={item}>
        {index > 0 && <span className="px-1 text-muted-foreground/70">›</span>}
        {item}
      </span>
    ))}
  </span>
);

const Command = ({ children }: { readonly children: string }) => (
  <code className="rounded border bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
    {children}
  </code>
);

const productName = "Fide";
export function assistantGuides(
  endpoint: string,
  mcpServerName: string,
  commands: ReturnType<typeof setupCommands>,
  workspace: string,
  onProjects: () => void,
  copy: (value: string, label: string) => ReactNode,
): AssistantGuide[] {
  const signIn = (assistant: string) => (
    <>
      Sign in to Fide, choose <Ui>{workspace}</Ui> and approve access. Ask {assistant} to list the
      tools it can use.
    </>
  );
  return [
    {
      name: "T3 Code",
      method: "Project access",
      logo: T3Wordmark,
      steps: [
        <>
          In <Ui>Projects</Ui>, choose which projects can use this server.
          <div className="mt-2">
            <Button size="sm" variant="outline" onClick={onProjects}>
              Choose projects
            </Button>
          </div>
        </>,
        <>
          Select <Ui>Save changes</Ui> to apply your selection.
        </>,
      ],
    },

    {
      name: "Claude",
      logo: ClaudeLogo,
      method: "Custom connector",
      link: { href: "https://claude.ai/customize/connectors", label: "Open Claude connectors" },
      steps: [
        <>
          Open <Path items={["Customize", "Connectors"]} />, then{" "}
          <Path items={["Add connector", "Add custom connector"]} />.
        </>,
        <>
          Name it <Ui>{productName}</Ui>, paste your MCP URL and click <Ui>Continue</Ui>.
          {copy(endpoint, "Copy MCP URL")}
        </>,
        <>
          Keep <Ui>Sign in now</Ui> and <Ui>Register automatically</Ui> selected, then click{" "}
          <Ui>Add</Ui>.
        </>,
        signIn("Claude"),
      ],
      screenshot: {
        src: claudeScreenshot,
        width: 538,
        height: 451,
        alt: "Claude's Add custom connector dialog with Executor entered",
        caption: "Claude’s Add custom connector dialog",
      },
      note: (
        <>
          On Team or Enterprise, an Owner first adds {productName} under{" "}
          <Path items={["Organization settings", "Connectors"]} /> (Add › Custom › Web). Members
          then click <Ui>Connect</Ui> next to {productName}.
        </>
      ),
    },
    {
      name: "ChatGPT",
      logo: ChatGptLogo,
      method: "Custom MCP plugin",
      link: { href: "https://chatgpt.com/plugins", label: "Open ChatGPT plugins" },
      steps: [
        <>
          Open <Ui>Plugins</Ui>, click <Ui>Add</Ui>, then <Ui>Add custom MCP server</Ui>.
        </>,
        <>
          Name it <Ui>{productName}</Ui>, paste your MCP URL and choose <Ui>OAuth</Ui>.
          {copy(endpoint, "Copy MCP URL")}
        </>,
        <>
          Review the warning, click <Ui>Create as a plugin</Ui>, then <Ui>Connect</Ui>.
        </>,
        signIn("ChatGPT"),
      ],
      screenshot: {
        src: chatgptScreenshot,
        width: 600,
        height: 760,
        alt: "ChatGPT's Add custom MCP server dialog with Executor, the MCP URL and OAuth",
        caption: "ChatGPT’s Add custom MCP server dialog",
      },
      note: <>Your workspace admin may need to allow custom MCP servers.</>,
    },
    {
      name: "OpenCode",
      logo: OpenCodeLogo,
      method: "Terminal",
      steps: [
        <>
          Add {productName} from your terminal.
          {copy(commands.openCodeAdd, "Copy assistant setup")}
        </>,
        <>
          Open the sign-in page.
          {copy(commands.openCodeAuth, "Copy sign-in command")}
        </>,
        signIn("OpenCode"),
      ],
      note: (
        <>
          On OpenCode 2, add <Command>--global</Command> to use {productName} in every project.
        </>
      ),
    },
    {
      name: "Claude Code",
      logo: ClaudeLogo,
      method: "Terminal",
      steps: [
        <>
          Add {productName} from your terminal.
          {copy(commands.claudeAdd, "Copy assistant setup")}
        </>,
        <>
          In Claude Code, run <Command>/mcp</Command>, choose <Ui>{mcpServerName}</Ui> and select{" "}
          <Ui>Authenticate</Ui>.
        </>,
        signIn("Claude Code"),
      ],
    },
    {
      name: "Codex",
      logo: CodexLogo,
      method: "Terminal",
      steps: [
        <>
          Add {productName} from your terminal.
          {copy(commands.codexAdd, "Copy assistant setup")}
        </>,
        <>
          Open the sign-in page.
          {copy(commands.codexAuth, "Copy sign-in command")}
        </>,
        signIn("Codex"),
      ],
    },
    {
      name: "Devin",
      logo: DevinLogo,
      method: "Custom MCP",
      link: { href: "https://app.devin.ai/customize?tab=mcps", label: "Open Devin MCPs" },
      steps: [
        <>
          Open <Path items={["Customize", "MCPs"]} />, select <Ui>Personal</Ui>, then{" "}
          <Path items={["Add MCP", "New MCP"]} />.
        </>,
        <>
          Name it <Ui>{productName}</Ui>. Set Transport type to <Ui>HTTP</Ui> and Authentication to{" "}
          <Ui>OAuth</Ui>.
        </>,
        <>
          Paste your MCP URL into <Ui>Server URL</Ui> and click <Ui>Add</Ui>.
          {copy(endpoint, "Copy MCP URL")}
        </>,
        <>
          Click <Ui>Connect</Ui> next to {productName}. {signIn("Devin")}
        </>,
      ],
      screenshot: {
        src: devinScreenshot,
        width: 799,
        height: 810,
        alt: "Devin's New MCP form with Executor, HTTP transport and OAuth authentication",
        caption: "Devin’s New MCP form",
      },
      note: "In an organization, Personal access lets each member sign in with their own account.",
    },
    {
      name: "Grok Bot",
      logo: GrokLogo,
      method: "Chat message",
      steps: [
        <>
          Send Grok Bot this message.
          {copy(commands.prompt, "Copy prompt")}
        </>,
        <>
          Open the sign-in link Grok Bot shows. Sign in to Fide, choose <Ui>{workspace}</Ui> and
          approve access.
        </>,
      ],
    },
    {
      name: "Grok",
      logo: GrokLogo,
      method: "Custom connector",
      link: { href: "https://grok.com/", label: "Open Grok" },
      steps: [
        <>
          Open <Path items={["Plugins", "Connectors"]} />, click <Ui>New Connector</Ui> and choose{" "}
          <Ui>Custom</Ui>.
        </>,
        <>
          Name it <Ui>{productName}</Ui>, paste your MCP URL into <Ui>Server URL</Ui> and click{" "}
          <Ui>Add Connector</Ui>.{copy(endpoint, "Copy MCP URL")}
        </>,
        <>Follow the connector&rsquo;s sign-in link. {signIn("Grok")}</>,
      ],
      screenshot: {
        src: grokScreenshot,
        width: 520,
        height: 304,
        alt: "Grok's Custom Connector form with Executor and the MCP URL",
        caption: "Grok’s Custom Connector form",
      },
    },
    {
      name: "Muse",
      logo: MuseLogo,
      method: "Chat message",
      link: { href: "https://muse.ai/", label: "Open Muse" },
      steps: [
        <>
          Send Muse this message.
          {copy(commands.prompt, "Copy prompt")}
        </>,
        <>
          Open the sign-in link or button Muse shows. Sign in to Fide, choose <Ui>{workspace}</Ui>{" "}
          and approve access.
        </>,
      ],
      screenshot: {
        src: museScreenshot,
        width: 780,
        height: 90,
        alt: "A setup message typed into Muse's chat box",
        caption: "Where the message goes in Muse",
      },
    },
    {
      name: "Other",
      logo: PlugIcon,
      method: "Any remote MCP client",
      steps: [
        <>
          In your assistant&rsquo;s settings, add a custom connector or remote MCP server named{" "}
          <Ui>{productName}</Ui>.
        </>,
        <>
          Choose <Ui>Streamable HTTP</Ui> with <Ui>OAuth</Ui> and paste your MCP URL.
          {copy(endpoint, "Copy MCP URL")}
        </>,
        <>Start its Connect or sign-in action. {signIn("your assistant")}</>,
      ],
      note: "Your assistant needs to support remote MCP servers with OAuth sign-in.",
    },
  ];
}
