export function setAdminToken(token: string) {
  document.cookie = `admin-token=${token}; path=/`;
}
