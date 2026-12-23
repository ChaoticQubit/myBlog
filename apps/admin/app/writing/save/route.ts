import { action } from "../../../lib/action.ts";
import { ESSAY_LIMITS } from "../../../lib/articles.ts";
import {
  type EssayRequest,
  type EssayStored,
  parseEssayRequest,
  saveEssayRequest,
} from "../../../lib/essay-page.ts";

export const dynamic = "force-dynamic";

export const POST = action<EssayRequest, EssayStored>({
  ...ESSAY_LIMITS,
  parse: parseEssayRequest,
  save: saveEssayRequest,
});
