import { getLogger } from "./logger";
import { getAccessToken } from "./hiloApi";
import { Device } from "./graphql/graphql";
import { createClient } from "graphql-ws";
import { SUPPORTED_DEVICES } from "./devices/types";
import { graphql } from "./graphql/gql";
import WebSocket from "ws";

const SUBSCRIPTION_QUERY = graphql(/* GraphQL */ `
  subscription onAnyDeviceUpdated($locationHiloId: String!) {
    onAnyDeviceUpdated(locationHiloId: $locationHiloId) {
      deviceType
      locationHiloId
      transmissionTime
      operationId
      status
      device {
        __typename
        ... on BasicSwitch {
          deviceType
          hiloId
          physicalAddress
          connectionStatus
          state
          power {
            value
            kind
          }
        }
        ... on BasicLight {
          deviceType
          hiloId
          physicalAddress
          connectionStatus
          state
          hue
          level
          saturation
          colorTemperature
          lightType
        }
        ... on HeatingFloorThermostat {
          deviceType
          hiloId
          physicalAddress
          connectionStatus
          ambientHumidity
          gDState
          version
          zigbeeVersion
          thermostatType
          physicalAddress
          floorMode
          power {
            value
            kind
          }
          ambientTemperature {
            value
            kind
          }
          ambientTempSetpoint {
            value
            kind
          }
          maxAmbientTempSetpoint {
            value
            kind
          }
          minAmbientTempSetpoint {
            value
            kind
          }
          floorLimit {
            value
          }
        }
        ... on BasicDimmer {
          deviceType
          hiloId
          physicalAddress
          connectionStatus
          state
          level
          power {
            value
            kind
          }
        }
        ... on BasicThermostat {
          deviceType
          hiloId
          physicalAddress
          connectionStatus
          ambientHumidity
          gDState
          version
          zigbeeVersion
          ambientTemperature {
            value
            kind
          }
          ambientTempSetpoint {
            value
            kind
          }
          maxAmbientTempSetpoint {
            value
            kind
          }
          minAmbientTempSetpoint {
            value
            kind
          }
          maxAmbientTempSetpointLimit {
            value
            kind
          }
          minAmbientTempSetpointLimit {
            value
            kind
          }
          heatDemand
          power {
            value
            kind
          }
          mode
          allowedModes
        }
      }
    }
  }
`);

export const setupSubscription = async (
  locationHiloId: string,
  onUpdate: (device: Device) => void,
) => {
  const logger = getLogger();

  try {
    logger.debug("Setting up subscription");
    const client = createClient({
      // Evaluated on every (re)connect so the current access token is used;
      // the token expires after ~1h and is refreshed in hiloApi.
      url: () =>
        `wss://platform.hiloenergie.com/api/digital-twin/v3/graphql?access_token=${getAccessToken()}`,
      retryAttempts: Infinity,
      // The default only retries close events; a handshake failure such as
      // a 401 with an expired token is an ErrorEvent and would stop for good.
      shouldRetry: () => true,
      // Exponential backoff capped at 60s (the default is uncapped).
      retryWait: async (retries) => {
        const delay = Math.min(2 ** retries * 1000, 60_000);
        const jitter = Math.floor(Math.random() * 2700 + 300);
        logger.debug(
          `GraphQL subscription reconnecting (attempt ${retries + 1})`,
        );
        await new Promise((resolve) => setTimeout(resolve, delay + jitter));
      },
      webSocketImpl: WebSocket,
    });

    const subscriptionIter = client.iterate<{
      onAnyDeviceUpdated: { device: Device };
    }>({
      query: SUBSCRIPTION_QUERY.toString(),
      variables: { locationHiloId },
    });

    (async () => {
      try {
        for await (const event of subscriptionIter) {
          logger.debug("GraphQL subscription event: ", event);
          if (event.data?.onAnyDeviceUpdated) {
            if (
              SUPPORTED_DEVICES.includes(
                event.data.onAnyDeviceUpdated.device.__typename!,
              )
            ) {
              onUpdate(event.data.onAnyDeviceUpdated.device);
            }
          }
        }
      } catch (err) {
        logger.error("GraphQL subscription loop error:", err);
      }
    })();

    return {
      client,
      close: () => {
        try {
          client.dispose();
        } catch (e) {
          logger.error("Error closing subscription client:", e);
        }
      },
    } as const;
  } catch (error) {
    logger.error("Error setting up subscription:", error);
    return null;
  }
};
