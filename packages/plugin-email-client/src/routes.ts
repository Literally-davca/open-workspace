import * as accounts from "./routes/accounts";
import * as account from "./routes/account";
import * as refresh from "./routes/refresh";
import * as search from "./routes/search";

/** Route handlers by the path they answer under /api. */
export default {
	"email-client": accounts,
	"email-client/[id]": account,
	"email-client/[id]/search": search,
	"email-client/refresh": refresh,
};
