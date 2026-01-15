#!/bin/bash

# Script to list available Stanford dataset areas and rooms
# Usage: ./list-rooms.sh [area]
# Example: ./list-rooms.sh Area_1

API_URL="http://localhost:5067/api"

if [ $# -eq 0 ]; then
    echo "Available Areas:"
    echo "================"
    curl -s "${API_URL}/stanford/areas" | jq -r '.[]' 2>/dev/null || curl -s "${API_URL}/stanford/areas"
    echo ""
    echo "Usage: $0 <area> to list rooms in an area"
    echo "Example: $0 Area_1"
else
    AREA=$1
    echo "Rooms in ${AREA}:"
    echo "================"
    curl -s "${API_URL}/stanford/rooms?area=${AREA}" | jq -r '.[]' 2>/dev/null || curl -s "${API_URL}/stanford/rooms?area=${AREA}"
fi
