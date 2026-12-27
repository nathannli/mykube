#!/bin/bash
OUT=/var/lib/node_exporter/textfile_collector/highflow.prom
SENSORS=$(sensors -j 2>/dev/null)
HW=$(echo "$SENSORS" | jq -r 'keys[] | select(startswith("highflownext-"))' | head -1)
DATA=$(echo "$SENSORS" | jq --arg hw "$HW" '.[$hw]')

if [ -z "$DATA" ] || [ "$DATA" = "null" ]; then
  echo "[$(date)] ERROR: Failed to retrieve sensor data"
  cat <<EOF >$OUT
# HELP highflow_up Whether the Highflow Next sensor was read successfully
# TYPE highflow_up gauge
highflow_up 0
EOF
  exit 1
fi

# Extract + calculate
FLOW=$(echo $DATA | jq '."Flow [dL/h]".fan1_input / 10')
WATER_QUALITY=$(echo $DATA | jq '."Water quality [%]".fan2_input / 100')
CONDUCTIVITY=$(echo $DATA | jq '."Conductivity [nS/cm]".fan3_input')
COOLANT_TEMP=$(echo $DATA | jq '."Coolant temp".temp1_input')
DISSIPATED_POWER=$(echo "$DATA" | jq '."Dissipated power".power1_input | numbers | . / 1000')

{
  cat <<EOF &&
# HELP highflow_up Whether the Highflow Next sensor was read successfully
# TYPE highflow_up gauge
highflow_up 1
# HELP highflow_flow_lph Flow rate in liters per hour
# TYPE highflow_flow_lph gauge
highflow_flow_lph $FLOW
# HELP highflow_water_quality_percent Water quality percentage
# TYPE highflow_water_quality_percent gauge
highflow_water_quality_percent $WATER_QUALITY
# HELP highflow_conductivity_nscm Conductivity in nS/cm
# TYPE highflow_conductivity_nscm gauge
highflow_conductivity_nscm $CONDUCTIVITY
# HELP highflow_coolant_temp_celsius Coolant temperature in Celsius
# TYPE highflow_coolant_temp_celsius gauge
highflow_coolant_temp_celsius $COOLANT_TEMP
EOF
  if [ -n "$DISSIPATED_POWER" ]; then
    cat <<EOF
# HELP highflow_dissipated_power_watts Dissipated power in Watts
# TYPE highflow_dissipated_power_watts gauge
highflow_dissipated_power_watts $DISSIPATED_POWER
EOF
  fi
} >$OUT

if [ $? -eq 0 ]; then
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] OK: Metrics written to $OUT"
else
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] ERROR: Failed to write metrics to $OUT"
  exit 1
fi
