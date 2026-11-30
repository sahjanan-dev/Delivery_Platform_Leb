import { AppException } from "./app-exception";

// 403 — the caller is known but is not allowed to do this
export class ForbiddenException extends AppException {
  constructor(message = "You are not allowed to do this") {
    super(403, "FORBIDDEN", message);
  }
}
