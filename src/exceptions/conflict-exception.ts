import { AppException } from "./app-exception";

// 409 — the record can't be changed or removed because other records depend on it,
// or it changed since the caller loaded it (code "ORDER_CHANGED" or "RIDER_CHANGED")
export class ConflictException extends AppException {
  constructor(message = "This record is still in use", code = "CONFLICT") {
    super(409, code, message);
  }
}
