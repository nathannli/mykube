Home Assistant runs in Docker Desktop on rpi5 with host networking, so it listens on `http://10.20.0.167:8123`. To use it at `https://myhomeassistant.internal`, k3s Traefik terminates TLS and forwards to the host.

install docker desktop: https://docs.docker.com/desktop/setup/install/linux/debian/
- use the apt method, not the .deb method

automation functions are located in rpi5

created automation in HA, copy remote-start-computers from google home.
set trigger as webhook

## files

- `compose.yaml`, `start.sh`: Home Assistant container on rpi5.
- `service.yaml`, `endpointslice.yaml`: Kubernetes Service without a selector. The EndpointSlice points the Service to `10.20.0.167:8123` on rpi5.
- `ingress.yaml`: Traefik ingress for `myhomeassistant.internal` with TLS secret `homeassistant-tls`.
- `deploy.sh`: creates the namespace and applies the ingress files.

## dns and tls

- DNS: `myhomeassistant.internal` is in `unbound/pi.conf` (A `10.20.0.167`, AAAA `fd10:20::167`). Unbound runs on rpi4 (`10.20.0.203`). From the Mac repo root:

      scp unbound/pi.conf rpi4:/tmp/pi.conf
      ssh rpi4 'cp /etc/unbound/unbound.conf.d/pi.conf ~/pi.conf.bak'
      ssh rpi4 'sudo install -m 644 /tmp/pi.conf /etc/unbound/unbound.conf.d/pi.conf && \
        unbound-checkconf && sudo systemctl restart unbound'

- TLS: make the certificate on rpi5 with its `mkcert` root CA. The Mac or browser must trust that CA.

      cd /home/nathan/git/mykube/homeassistant
      mkcert myhomeassistant.internal
      kubectl get namespace homeassistant || kubectl create namespace homeassistant
      kubectl -n homeassistant create secret tls homeassistant-tls \
        --cert=myhomeassistant.internal.pem --key=myhomeassistant.internal-key.pem \
        --dry-run=client -o yaml > tls-secret.yaml
      ./deploy.sh

`myhomeassistant.internal*.pem` and `tls-secret.yaml` are gitignored and exist only on rpi5. A rebuilt Pi needs a new cert. Without the secret, Traefik uses its default self-signed certificate.

## home assistant config

Traefik connects to Home Assistant over HTTP on the host. Configure Home Assistant in Settings > System > Network.

- HTTP server > Reverse proxy: turn on Trust X-Forwarded-For and add trusted proxy `10.42.0.0/16` (the k3s pod network). Click Save and restart. Home Assistant 2026.12 stores HTTP settings in `/config/.storage/http`; an `http:` block in `configuration.yaml` is ignored. Home Assistant stages the change as a pending config and reverts it after 5 minutes unless it is confirmed (promoted). After the restart, confirm the pending config (the `http/config/promote` websocket command, or the confirm prompt in the UI) so it becomes the stable config.
- Home Assistant URL: set Internet and Local network to `https://myhomeassistant.internal`. Turn off Automatic for the local network URL so the field can be edited.

## check

From the Mac or rpi5:

    curl -s -o /dev/null -w "%{http_code}\n" --cacert ~/.local/share/mkcert/rootCA.pem \
      --resolve myhomeassistant.internal:443:10.20.0.167 https://myhomeassistant.internal/

It must return `200`.
