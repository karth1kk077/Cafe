# Café production pilot

Use one installation and one database per café. The steps below assume a Linux server with Docker Compose, an HTTPS hostname that points to it, and inbound TCP ports 80 and 443. Only Caddy publishes ports. The Compose project uses its own volumes under the name `cafe-production`.

## 1. Prepare the café

- Confirm the café name, logo, menu, prices, table numbers, and who will own the admin account.
- Verify the menu and prices with the café owner and confirm permission to use the photos commercially. If the installation is for a different café, replace the bundled Hyve branding, menu, and photos before building its release.
- Review the production dependencies with `npm audit --omit=dev` before publishing the release.
- Ask the café to verify currency, tax, and service charge settings. Staff can record payments in the app. If the café uses a separate till or payment service, agree on how staff will handle those payments during the pilot.

## 2. Install the release

From the release checkout, create a private configuration file, then set the domain and a release tag such as the Git commit identifier. Generate a different hexadecimal value for each of the three secrets using `openssl rand -hex 32`. Keep the database password stable across routine updates.

```bash
umask 077
cp -n .env.production.example .env.production.local
```

`CAFE_DOMAIN` is a hostname without `https://` or a trailing slash. Keep `.env.production.local` out of source control and handoff archives.

After DNS points to the server, run these commands from the same checkout directory for each deployment. The migration job must succeed before the API starts.

```bash
docker compose --env-file .env.production.local -f docker-compose.production.yml config --quiet
docker compose --env-file .env.production.local -f docker-compose.production.yml build api web
docker compose --env-file .env.production.local -f docker-compose.production.yml up -d
```

Open `https://<café-domain>/api/ready` and check that it reports `ready` with the database up. The public customer, kitchen, and waiter pages use the same HTTPS domain.

## 3. Create the owner account

Use the Bash prompt below on the server for the first admin. The password is entered without echo and passed through standard input. Use at least 12 characters and at most 72 bytes. Store the owner credential securely and share it directly with the owner through an agreed secure channel.

```bash
read -r -p "Owner email: " CAFE_ADMIN_EMAIL
read -r -p "Owner name: " CAFE_ADMIN_NAME
read -r -s -p "Owner password: " cafe_admin_password
printf '\n'
printf '%s' "$cafe_admin_password" |
  docker compose --env-file .env.production.local -f docker-compose.production.yml \
    exec -T -e "CAFE_ADMIN_EMAIL=$CAFE_ADMIN_EMAIL" -e "CAFE_ADMIN_NAME=$CAFE_ADMIN_NAME" \
    api ./node_modules/.bin/tsx prisma/bootstrap-admin.ts
unset cafe_admin_password
```

Sign in at `/admin`. Set the café name, currency, tax, and service charge under **Settings**, then create separate Kitchen and Waiter accounts under **Staff**. Add the first tables under **Tables & QR**. Check the café name on the ordering page, QR cards, and bills before printing.

## 4. Run the pilot

Start with one or two tables. Have the waiter open a visit and share its guest code. Scan the table QR with a phone on mobile data, open the cart, enter the code, and place an order. Mark the dish preparing and ready in the kitchen, then mark it served as the waiter. Generate the bill, record a test payment, and close the visit. Confirm that the customer can still view their receipt and that the next party needs its own visit code. Let the staff repeat the flow on their own devices.

## 5. Back up before launch and upgrades

Save database backups in an access-controlled location separate from the server. Also preserve any café assets stored outside the database. Restore a copy into an isolated test database before relying on the backup. Take a fresh backup before each upgrade and keep the previous app image versions. If a migration changes the schema, validate compatibility before rolling back only the app.

```bash
umask 077
docker compose --env-file .env.production.local -f docker-compose.production.yml \
  exec -T postgres pg_dump -U cafe -d cafe_db -Fc > "cafe-$(date +%F-%H%M).dump"
```
