'use client';

import { useEffect, useState } from 'react';
import { WeekStartSetting } from '@/src/utils/dateFormat';

export function useWeekStartsOn(): WeekStartSetting | undefined {
  const [weekStartsOn, setWeekStartsOn] = useState<WeekStartSetting | undefined>(undefined);

  useEffect(() => {
    const fetchWeekStartsOn = async () => {
      try {
        const authToken = localStorage.getItem('authToken');
        const headers: HeadersInit = authToken ? {
          'Authorization': `Bearer ${authToken}`
        } : {};

        const response = await fetch('/api/settings', { headers });
        if (response.ok) {
          const data = await response.json();
          setWeekStartsOn(data.data?.weekStartsOn as WeekStartSetting | undefined);
        }
      } catch (error) {
        console.error('Error fetching settings:', error);
      }
    };

    fetchWeekStartsOn();
  }, []);

  return weekStartsOn;
}
