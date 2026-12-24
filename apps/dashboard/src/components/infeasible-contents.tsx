// What the Feasibility Check refused of a plan (ADR-111), each with the production service's reason.
export function InfeasibleContents({ contents }: { contents: readonly { title: string; reason: string }[] }) {
  return (
    <ul aria-label="Infeasible contents" className="m-0 grid min-w-0 list-none gap-2 p-0">
      {contents.map((content, index) => (
        <li key={index} className="min-w-0 break-words text-sm">
          <span className="font-medium">{content.title}</span>
          <span className="block text-muted-foreground">{content.reason}</span>
        </li>
      ))}
    </ul>
  );
}
