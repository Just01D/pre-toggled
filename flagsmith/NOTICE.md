# Flagsmith files

`docker-compose.official.yml` and `openapi.json` come from [Flagsmith](https://github.com/Flagsmith/flagsmith) v2.295.2, which is open source under the BSD 3-Clause licence. `docker-compose.yml` is our edited copy of their compose file. Its secrets are read from `flagsmith/.env`, which is never committed; see `.env.example` for the variables.
