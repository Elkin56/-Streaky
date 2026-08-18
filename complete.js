import { handler, authenticate, json, readBody, inviteLink } from "../lib/api-utils.js";
import { joinChallenge, leaveChallenge, reactToEvent, updateSettings } from "../lib/store.js";

/** POST /api/social — челленджи, реакции, настройки, ссылка-приглашение. */
export default handler(async (req, res) => {
  if (req.method !== "POST") return json(res, 405, { error: "method_not_allowed" });

  const auth = await authenticate(req, res);
  if (!auth) return;

  const { user, today } = auth;
  const body = readBody(req);

  switch (body.action) {
    case "join_challenge":
      return json(res, 200, await joinChallenge(user.id, Number(body.challengeId), today));

    case "leave_challenge":
      return json(res, 200, await leaveChallenge(user.id, Number(body.challengeId), today));

    case "react": {
      const result = await reactToEvent(user.id, Number(body.eventId), body.emoji);
      return json(res, result.error ? 400 : 200, result);
    }

    case "settings":
      return json(res, 200, await updateSettings(user.id, body));

    case "invite_link":
      return json(res, 200, { link: inviteLink(user.id) });

    default:
      return json(res, 400, { error: "unknown_action" });
  }
});
