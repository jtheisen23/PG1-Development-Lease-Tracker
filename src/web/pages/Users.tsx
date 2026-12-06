import { useState } from "react";
import { ROLES, type Role } from "../../shared/constants";
import { api, useApi } from "../api";
import { FormDialog } from "../components/FormDialog";
import { ErrorBox, fmtStamp, Loading, PageHead, useToast } from "../components/ui";
import { useSession } from "../session";

interface UserRow {
  id: number;
  email: string;
  name: string;
  role: Role;
  disabled: number;
  must_change_password: number;
  created_at: string;
  last_login_at: string | null;
}

export function UsersPage() {
  const { data, error, reload } = useApi<{ users: UserRow[] }>("/users");
  const { user: me, meta } = useSession();
  const [adding, setAdding] = useState(false);
  const [resetting, setResetting] = useState<UserRow | null>(null);
  const toast = useToast();
  const patch = async (u: UserRow, body: Record<string, unknown>, ok?: string) => {
    try {
      await api.patch(`/users/${u.id}`, body);
      if (ok) toast.ok(ok);
      await reload();
    } catch (e) {
      toast.err(e as Error);
    }
  };
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  return (
    <>
      <PageHead
        title="Users"
        sub="Only Reviewers and Admins can mark a store Verified."
        actions={
          <button className="primary" onClick={() => setAdding(true)}>
            + Add user
          </button>
        }
      />
      <div className="table-wrap">
        <table className="grid">
          <thead>
            <tr>
              <th>Name</th>
              <th>Email</th>
              <th>Role</th>
              <th>Last sign-in</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data.users.map((u) => (
              <tr key={u.id} className={u.disabled ? "done" : ""}>
                <td>{u.name}</td>
                <td>{u.email}</td>
                <td>
                  <select value={u.role} disabled={u.id === me?.id} onChange={(e) => patch(u, { role: e.target.value }, `${u.email} is now ${e.target.value}.`)} aria-label="Role">
                    {ROLES.map((r) => (
                      <option key={r} value={r}>
                        {meta?.roles[r] ?? r}
                      </option>
                    ))}
                  </select>
                </td>
                <td className="small muted">{u.last_login_at ? fmtStamp(u.last_login_at) : "never"}</td>
                <td>{u.disabled ? <span className="chip neutral">disabled</span> : u.must_change_password ? <span className="chip pending">temporary password</span> : <span className="chip ok">active</span>}</td>
                <td className="nowrap">
                  <button className="small" onClick={() => setResetting(u)}>
                    Reset password
                  </button>{" "}
                  {u.id !== me?.id && (
                    <button className="small" onClick={() => patch(u, { disabled: !u.disabled })}>
                      {u.disabled ? "Enable" : "Disable"}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {adding && (
        <FormDialog
          title="Add user"
          intro={<span className="muted">Give them the temporary password yourself. They are asked to choose their own at first sign-in.</span>}
          fields={[
            { key: "name", label: "Name", required: true },
            { key: "email", label: "Email", required: true },
            { key: "role", label: "Role", kind: "select", options: ROLES, required: true },
            { key: "password", label: "Temporary password (10+ characters)", required: true },
          ]}
          initial={{ role: "editor" }}
          submitLabel="Add user"
          onClose={() => setAdding(false)}
          onSubmit={async (v) => {
            await api.post("/users", v);
            toast.ok(`Added ${v.email}.`);
            await reload();
          }}
        />
      )}
      {resetting && (
        <FormDialog
          title={`Reset password for ${resetting.email}`}
          intro={<span className="muted">They are signed out everywhere and must choose a new password at next sign-in.</span>}
          fields={[{ key: "password", label: "Temporary password (10+ characters)", required: true }]}
          submitLabel="Reset password"
          onClose={() => setResetting(null)}
          onSubmit={async (v) => {
            await api.patch(`/users/${resetting.id}`, { password: v.password });
            toast.ok("Password reset.");
            await reload();
          }}
        />
      )}
    </>
  );
}
