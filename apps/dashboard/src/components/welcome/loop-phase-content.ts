import type { LoopPhase } from "@opengroow/protocol/marketing-loop";

// The onboarding's editorial copy per Loop phase (PRD §3, issue #404), verbatim from the approved text. The phase ids,
// order, labels, colours and icons come from the protocol and `loop-phase-presentation.ts`, never from here.
// Capabilities are named by function, never by a required Template.

export type PhaseConcept = { term: string; definition: string };

export type PhaseContent = {
  capability: string;
  headline: string;
  description: string;
  inPractice: string;
  concepts: PhaseConcept[];
};

export const LOOP_PHASE_CONTENT: Record<LoopPhase, PhaseContent> = {
  discover: {
    capability: "Research & Enrichment",
    headline: "Find what works before creating.",
    description:
      "Discover content, trends and creative ideas from your market. Your agents collect and enrich relevant sources, turning external content into actionable inspiration.",
    inPractice: "Your agents discover inspiring reels in your niche and analyse their hooks, formats and creative approaches.",
    concepts: [
      { term: "Sources", definition: "External content that inspires your marketing." },
      { term: "Enrichment", definition: "AI-powered analysis that makes sources easier to understand and reuse." },
    ],
  },
  plan: {
    capability: "Content Planning",
    headline: "Turn insights into a content strategy.",
    description:
      "Your strategy agent combines your Brand Core, objectives, available recipes, sources and past learnings to build your next content plan. You review and approve what your team will produce.",
    inPractice: "Your agent proposes three reels, two carousels and one blog article for your next period, each with a specific creative direction.",
    concepts: [
      { term: "Brand Core", definition: "Your business identity, audience, tone and objectives." },
      { term: "Content Plan", definition: "What to create, why and when to publish it." },
    ],
  },
  create: {
    capability: "Creative Production",
    headline: "Transform your ideas into approved content.",
    description:
      "Specialized creative agents turn briefs into videos, images, articles and more. They execute missions using reusable recipes that define how each type of content is produced, and you approve each deliverable.",
    inPractice: "A video agent creates a product demo reel while an image agent produces an educational carousel; you approve both before they go anywhere.",
    concepts: [
      { term: "Agents", definition: "Specialized AI workers with specific capabilities." },
      { term: "Recipes", definition: "Reusable methods for producing content." },
      { term: "Missions", definition: "Individual tasks assigned to an agent." },
      { term: "Brief", definition: "The creative instructions for a specific piece of content." },
    ],
  },
  publish: {
    capability: "Publishing",
    headline: "Get your content in front of your audience.",
    description: "Distribute your approved content through connected Publishers. You decide what goes live and when.",
    inPractice: "Your approved reel goes out to Instagram and your article is published to your website.",
    concepts: [
      { term: "Publishers", definition: "Integrations that distribute content to external platforms." },
      { term: "Publications", definition: "Content published to a connected channel." },
    ],
  },
  measure: {
    capability: "Analytics",
    headline: "Understand what actually performs.",
    description:
      "Connect analytics providers to collect real-world performance data. OpenGroow links results to publications and their recipes whenever attribution is available.",
    inPractice: "Compare views, shares and engagement across content formats and recipes.",
    concepts: [
      { term: "Analytics", definition: "Performance data collected from connected platforms." },
      { term: "Attribution", definition: "Connecting results to the content and recipes that generated them. Not every publication can be attributed to a recipe." },
    ],
  },
  learn: {
    capability: "Strategic Review",
    headline: "Make every cycle smarter.",
    description:
      "Your strategy agent reviews marketing performance, identifies promising approaches and records strategic learnings. These insights become part of your Strategic Memory and feed your next content plans.",
    inPractice: "Your agent identifies promising educational carousels and recommends testing new variations while exploring new creative approaches.",
    concepts: [
      { term: "Strategic Review", definition: "An analysis of marketing results and future opportunities." },
      { term: "Strategic Memory", definition: "Persistent learnings that inform future marketing decisions." },
      { term: "Exploration", definition: "Testing new creative approaches." },
      { term: "Exploitation", definition: "Building on approaches supported by previous results." },
    ],
  },
};
