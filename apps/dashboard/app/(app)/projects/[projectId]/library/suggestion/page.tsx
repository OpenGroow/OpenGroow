import { FamilySuggestionReviewPage } from "@/src/components/family-suggestion-review-page";

export default function Page({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const mappedParams = params.then(({ projectId }) => ({ instanceId: projectId }));
  return <FamilySuggestionReviewPage params={mappedParams} />;
}
