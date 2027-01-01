/** Private extension endpoint. The common boundary checks transport and method before dispatch. */
import type { LoaderFunctionArgs } from "react-router";
import { handleConsumer } from "~/lib/extensions-v1/consumer-http.server";
/** Require the live oauth/authorize checks, including revocation, on every GET. */
export const loader = ({ request }: LoaderFunctionArgs) =>
  handleConsumer(request, "oauth/authorize");
