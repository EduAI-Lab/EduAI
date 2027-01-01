/** Registrar-only account search for the extension workspace. */
import type { LoaderFunctionArgs } from "react-router";
import { handleAccountSearch } from "~/lib/extensions-v1/registry/accounts-http.server";

export const loader = ({ request }: LoaderFunctionArgs) => handleAccountSearch(request);
