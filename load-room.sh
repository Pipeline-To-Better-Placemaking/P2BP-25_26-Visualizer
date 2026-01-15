#!/bin/bash

# Script to load a Stanford dataset room via the API
# Usage: ./load-room.sh <area> <room> [downsample] [maxPoints]
# Example: ./load-room.sh Area_1 hallway_1 5 200000

API_URL="http://localhost:5067/api"

if [ $# -lt 2 ]; then
    echo "Usage: $0 <area> <room> [downsample] [maxPoints]"
    echo "Example: $0 Area_1 hallway_1 5 200000"
    echo ""
    echo "Available areas:"
    curl -s "${API_URL}/stanford/areas" | jq -r '.[]' 2>/dev/null || curl -s "${API_URL}/stanford/areas"
    exit 1
fi

AREA=$1
ROOM=$2
DOWNSAMPLE=${3:-5}
MAXPOINTS=${4:-200000}

# Check if backend is running
if ! curl -s "${API_URL}/stanford/areas" > /dev/null 2>&1; then
    echo "Error: Backend API is not responding at ${API_URL}"
    echo "Please make sure the backend is running:"
    echo "  cd GalleryModelApi && dotnet run"
    exit 1
fi

echo "Loading room: ${AREA}/${ROOM}"
echo "Downsample: ${DOWNSAMPLE}, Max Points: ${MAXPOINTS}"
echo ""

RESPONSE=$(curl -s -w "\nHTTP_STATUS:%{http_code}" -X POST "${API_URL}/stanford/load-active" \
  -H "Content-Type: application/json" \
  -d "{
    \"area\": \"${AREA}\",
    \"room\": \"${ROOM}\",
    \"downsample\": ${DOWNSAMPLE},
    \"maxPoints\": ${MAXPOINTS}
  }")

HTTP_STATUS=$(echo "$RESPONSE" | grep "HTTP_STATUS" | cut -d: -f2)
BODY=$(echo "$RESPONSE" | sed '/HTTP_STATUS/d')

if [ "$HTTP_STATUS" = "200" ] || [ "$HTTP_STATUS" = "" ]; then
    if command -v jq &> /dev/null && [ -n "$BODY" ]; then
        echo "$BODY" | jq .
    elif [ -n "$BODY" ]; then
        echo "$BODY"
    fi
    echo ""
    echo "✓ Room loaded successfully! Check the frontend at http://localhost:4200"
else
    echo "Error: Failed to load room (HTTP $HTTP_STATUS)"
    echo "$BODY"
    exit 1
fi
