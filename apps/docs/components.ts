import { defineComponents } from "blume";
import DocsHeader from "./components/DocsHeader.astro";

export default defineComponents({
  layout: {
    Header: DocsHeader,
  },
});
