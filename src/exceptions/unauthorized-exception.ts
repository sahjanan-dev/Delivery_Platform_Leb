import { AppException } from "./app-exception";

// 401 — no login, or the login is not valid any more (expired, signed out)
export class UnauthorizedException extends AppException {
  constructor(message = "Please sign in to continue.") {
    super(401, "UNAUTHORIZED", message);
  }
}
