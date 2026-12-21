FROM golang:1.26-bookworm AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY *.go ./
COPY admin ./admin
RUN go test ./... && go vet ./...
RUN CGO_ENABLED=1 go build -trimpath -o /out/crumb-sentry-backup .

FROM debian:bookworm-slim
RUN install -d -m 0700 -o 65532 -g 65532 /data
COPY --from=build /out/crumb-sentry-backup /usr/local/bin/crumb-sentry-backup
USER 65532:65532
ENV BACKUP_LISTEN_ADDR=:8080 BACKUP_DB_PATH=/data/backups.sqlite3
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/crumb-sentry-backup"]
