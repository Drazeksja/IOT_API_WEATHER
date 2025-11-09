import { useCallback, useState, useEffect, useRef } from "react";
import {
  ScrollView,
  View,
  Text,
  StyleSheet,
  RefreshControl,
  ActivityIndicator,
  TouchableOpacity,
} from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import { useMqttSensor } from "../hooks/useMqttSensor.js";
import { supabase } from "../services/supabaseClient.js";
import { DataTable } from "../components/DataTable.js";
import { SafeAreaView } from "react-native-safe-area-context";

const READINGS_PER_PAGE = 10;

export function MonitoringScreen() {
  const { temperature, timestamp, connectionState, error: mqttError } = useMqttSensor();
  const [readings, setReadings] = useState([]);
  const [currentPage, setCurrentPage] = useState(1);
  const [totalReadings, setTotalReadings] = useState(0);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const [thresholdValue, setThresholdValue] = useState(null);
  const subscriptionRef = useRef(null);
  const thresholdSubscriptionRef = useRef(null);

  // Fetch latest threshold from threshold_settings table
  const fetchLatestThreshold = useCallback(async () => {
    try {
      const { data, error: fetchError } = await supabase
        .from("threshold_settings")
        .select("value")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (fetchError) {
        console.error("Error fetching threshold:", fetchError);
        return null;
      }

      return data?.value ?? null;
    } catch (err) {
      console.error("Error fetching threshold:", err);
      return null;
    }
  }, []);

  const fetchReadings = useCallback(async (page = currentPage) => {
    // Don't fetch if we don't have a threshold value yet
    if (thresholdValue === null) {
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const from = (page - 1) * READINGS_PER_PAGE;
      const to = from + READINGS_PER_PAGE - 1;

      // Fetch data with filter: temperature > threshold_value, sorted by recorded_at descending
      const { data, error: fetchError, count } = await supabase
        .from("sensor_readings")
        .select("id, temperature, threshold_value, recorded_at", { count: "exact" })
        .gt("temperature", thresholdValue)
        .order("recorded_at", { ascending: false })
        .range(from, to);

      if (fetchError) {
        throw fetchError;
      }

      setReadings(data ?? []);
      setTotalReadings(count ?? 0);
    } catch (err) {
      setError(err.message || "Failed to fetch readings");
      console.error("Error fetching readings:", err);
    } finally {
      setLoading(false);
    }
  }, [currentPage, thresholdValue]);

  // Fetch threshold on mount and set up subscription for threshold changes
  useEffect(() => {
    const loadThreshold = async () => {
      const threshold = await fetchLatestThreshold();
      setThresholdValue(threshold);
    };
    loadThreshold();

    // Subscribe to threshold_settings changes
    const thresholdChannel = supabase
      .channel("threshold_settings_changes")
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "threshold_settings",
        },
        async () => {
          // When a new threshold is added, fetch the latest one
          const threshold = await fetchLatestThreshold();
          setThresholdValue(threshold);
        }
      )
      .subscribe();

    thresholdSubscriptionRef.current = thresholdChannel;

    return () => {
      if (thresholdSubscriptionRef.current) {
        supabase.removeChannel(thresholdSubscriptionRef.current);
      }
    };
  }, [fetchLatestThreshold]);

  // Set up real-time subscription for new sensor readings
  useEffect(() => {
    if (thresholdValue === null) {
      return; // Don't set up subscription until we have a threshold
    }

    let isMounted = true;
    
    // Subscribe to INSERT events on sensor_readings table
    const channel = supabase
      .channel("sensor_readings_changes")
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "sensor_readings",
        },
        (payload) => {
          const newRecord = payload.new;
          // Only process if temperature > threshold_value
          if (newRecord && typeof newRecord.temperature === "number" && newRecord.temperature > thresholdValue) {
            // When a new record is inserted that matches our filter, refresh if on page 1
            if (isMounted) {
              setCurrentPage((prevPage) => {
                if (prevPage === 1) {
                  // Refresh page 1 data
                  fetchReadings(1).catch(console.error);
                } else {
                  // Update total count
                  setTotalReadings((prev) => prev + 1);
                }
                return prevPage;
              });
            }
          }
        }
      )
      .subscribe();

    subscriptionRef.current = channel;

    return () => {
      isMounted = false;
      if (subscriptionRef.current) {
        supabase.removeChannel(subscriptionRef.current);
      }
    };
  }, [thresholdValue, fetchReadings]);

  // Fetch readings when page changes, component mounts, or threshold changes
  useFocusEffect(
    useCallback(() => {
      if (thresholdValue !== null) {
        fetchReadings(currentPage);
      }
    }, [currentPage, fetchReadings, thresholdValue])
  );

  // Fetch readings when threshold changes
  useEffect(() => {
    if (thresholdValue !== null) {
      // Reset to page 1 when threshold changes and fetch data
      setCurrentPage(1);
      fetchReadings(1);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [thresholdValue]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      // Refresh threshold first
      const threshold = await fetchLatestThreshold();
      if (threshold !== null) {
        setThresholdValue(threshold);
        // Fetch readings will be triggered by the threshold change effect
        // But we can also call it directly here to ensure it happens
        const from = (currentPage - 1) * READINGS_PER_PAGE;
        const to = from + READINGS_PER_PAGE - 1;
        const { data, error: fetchError, count } = await supabase
          .from("sensor_readings")
          .select("id, temperature, threshold_value, recorded_at", { count: "exact" })
          .gt("temperature", threshold)
          .order("recorded_at", { ascending: false })
          .range(from, to);
        
        if (!fetchError) {
          setReadings(data ?? []);
          setTotalReadings(count ?? 0);
        }
      }
    } finally {
      setRefreshing(false);
    }
  }, [currentPage, fetchLatestThreshold]);

  // Calculate pagination info
  const totalPages = Math.max(1, Math.ceil(totalReadings / READINGS_PER_PAGE));
  const canGoPrevious = currentPage > 1;
  const canGoNext = currentPage < totalPages && readings.length >= READINGS_PER_PAGE;

  const handlePrevious = () => {
    if (canGoPrevious) {
      const newPage = currentPage - 1;
      setCurrentPage(newPage);
      fetchReadings(newPage);
    }
  };

  const handleNext = () => {
    if (canGoNext) {
      const newPage = currentPage + 1;
      setCurrentPage(newPage);
      fetchReadings(newPage);
    }
  };

  return (
    <SafeAreaView style={{ flex: 1 }} edges={["top", "bottom"]}>
    <ScrollView
      style={styles.container}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
    >
      <View style={styles.card}>
        <Text style={styles.title}>Realtime Temperature</Text>
        <View style={styles.valueRow}>
          <Text style={styles.temperatureText}>
            {typeof temperature === "number" ? `${temperature.toFixed(2)}°C` : "--"}
          </Text>
        </View>
        <Text style={styles.metaText}>MQTT status: {connectionState}</Text>
        {timestamp && (
          <Text style={styles.metaText}>
            Last update: {new Date(timestamp).toLocaleString()}
          </Text>
        )}
        {mqttError && <Text style={styles.errorText}>MQTT error: {mqttError}</Text>}
      </View>

      <View style={styles.sectionHeader}>
        <Text style={styles.sectionTitle}>Triggered Readings History</Text>
        {loading && <ActivityIndicator />}
      </View>
      {thresholdValue === null && !loading && (
        <Text style={styles.metaText}>Loading threshold settings...</Text>
      )}
      {error && <Text style={styles.errorText}>Failed to load history: {error}</Text>}
      <DataTable
        columns={[
          {
            key: "recorded_at",
            title: "Timestamp",
            render: (value) => (value ? new Date(value).toLocaleString() : "--"),
          },
          {
            key: "temperature",
            title: "Temperature (°C)",
            render: (value) =>
              typeof value === "number" ? `${Number(value).toFixed(2)}` : "--",
          },
          {
            key: "threshold_value",
            title: "Threshold (°C)",
            render: (value) =>
              typeof value === "number" ? `${Number(value).toFixed(2)}` : "--",
          },
        ]}
        data={readings}
        keyExtractor={(item) => item.id}
      />
      
      {/* Pagination Controls */}
      <View style={styles.paginationContainer}>
        <TouchableOpacity
          style={[styles.paginationButton, !canGoPrevious && styles.paginationButtonDisabled]}
          onPress={handlePrevious}
          disabled={!canGoPrevious}
        >
          <Text style={[styles.paginationButtonText, !canGoPrevious && styles.paginationButtonTextDisabled]}>
            Previous
          </Text>
        </TouchableOpacity>
        
        <Text style={styles.paginationInfo}>
          Page {currentPage} of {totalPages || 1}
        </Text>
        
        <TouchableOpacity
          style={[styles.paginationButton, !canGoNext && styles.paginationButtonDisabled]}
          onPress={handleNext}
          disabled={!canGoNext}
        >
          <Text style={[styles.paginationButtonText, !canGoNext && styles.paginationButtonTextDisabled]}>
            Next
          </Text>
        </TouchableOpacity>
      </View>
    </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#f8f9fb",
    padding: 16,
  },
  card: {
    backgroundColor: "#fff",
    padding: 20,
    borderRadius: 12,
    marginBottom: 16,
    shadowColor: "#000",
    shadowOpacity: 0.05,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  title: {
    fontSize: 18,
    fontWeight: "600",
    marginBottom: 12,
  },
  valueRow: {
    flexDirection: "row",
    alignItems: "flex-end",
  },
  temperatureText: {
    fontSize: 48,
    fontWeight: "700",
    color: "#ff7a59",
  },
  metaText: {
    marginTop: 8,
    color: "#555",
  },
  errorText: {
    marginTop: 8,
    color: "#c82333",
  },
  sectionHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: "600",
  },
  paginationContainer: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginTop: 16,
    marginBottom: 24,
    paddingHorizontal: 8,
  },
  paginationButton: {
    backgroundColor: "#2563eb",
    paddingVertical: 12,
    paddingHorizontal: 24,
    borderRadius: 8,
    minWidth: 100,
    alignItems: "center",
    justifyContent: "center",
  },
  paginationButtonDisabled: {
    backgroundColor: "#e5e7eb",
    opacity: 0.6,
  },
  paginationButtonText: {
    color: "#fff",
    fontWeight: "600",
    fontSize: 14,
  },
  paginationButtonTextDisabled: {
    color: "#9ca3af",
  },
  paginationInfo: {
    fontSize: 14,
    color: "#6b7280",
    fontWeight: "500",
  },
});
