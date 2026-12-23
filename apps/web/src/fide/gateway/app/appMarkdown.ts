import { createMarkdownRenderer } from "~/components/chat/markdownRenderer";

const markdown = createMarkdownRenderer({
  markdown: {
    math: false,
    breaks: false,
    escapeHtml: true,
    insights: false,
    extensions: { inert: true },
  },
  components: {},
  urlTransform: () => "",
});
export function renderAppMarkdown(text: string) {
  return markdown.element(markdown.parse(text));
}
