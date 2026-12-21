import { UserService } from "@/services/user-service";
import { handleError, json } from "@/exceptions/handle-error";
import { ForbiddenException } from "@/exceptions/forbidden-exception";
import { getUserActor } from "@/lib/get-actor";

// All HTTP handlers for users live here.
// Next.js finds them through the small files in src/app/api/users/ that re-export them.

type Ctx = { params: Promise<{ id: string }> };

// Only admins can manage users: a user's role is set here, so anyone else could make themselves an admin.
// 401 if not signed in, 403 if signed in as anyone but an ADMIN
async function requireAdmin(req: Request): Promise<void> {
  const actor = await getUserActor(req);
  if (actor.role !== "ADMIN") {
    throw new ForbiddenException("Only admins can manage users.");
  }
}
export class UserRoute {
  // GET /api/users?limit=20&offset=0
  static async list(req: Request): Promise<Response> {
    try {
      await requireAdmin(req);
      const query = Object.fromEntries(new URL(req.url).searchParams);
      return json(await UserService.list(query));
    } catch (err) {
      return handleError(err);
    }
  }

  // POST /api/users
  static async create(req: Request): Promise<Response> {
    try {
      await requireAdmin(req); // the body sets the role: anyone else could create an ADMIN
      return json(await UserService.createUser(await req.json()), 201);
    } catch (err) {
      return handleError(err);
    }
  }

  // GET /api/users/:id
  static async getById(req: Request, { params }: Ctx): Promise<Response> {
    try {
      await requireAdmin(req);
      return json(await UserService.getById(await params));
    } catch (err) {
      return handleError(err);
    }
  }

  // PATCH /api/users/:id
  static async update(req: Request, { params }: Ctx): Promise<Response> {
    try {
      await requireAdmin(req); // the body can change the role
      return json(await UserService.update(await params, await req.json()));
    } catch (err) {
      return handleError(err);
    }
  }

  // DELETE /api/users/:id (soft delete)
  static async delete(req: Request, { params }: Ctx): Promise<Response> {
    try {
      await requireAdmin(req);
      return json(await UserService.delete(await params));
    } catch (err) {
      return handleError(err);
    }
  }
}
