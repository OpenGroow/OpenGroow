import { MarketingLoopPage } from "@/src/components/marketing-loop-page";

export default function Page({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const mappedParams = params.then(({ projectId }) => ({ instanceId: projectId }));
  return <MarketingLoopPage params={mappedParams} />;
}
