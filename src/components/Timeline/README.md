# Timeline Component

The Timeline component provides activity tracking interfaces for displaying and managing baby activities like sleep, feeding, diaper changes, baths, and notes.

## Component Structure

The Timeline component has two versions:

### TimelineV2 (current)

The active implementation, located in `TimelineV2/`:

1. **TimelineV2/index.tsx** - Main component that composes all sub-components and manages shared state
2. **TimelineV2ActivityList.tsx** - Displays the list of activities with pagination
3. **TimelineV2DailyStats.tsx** - Summary statistics for the selected day
4. **TimelineV2Heatmap.tsx** - Heatmap visualization of activities
5. **useActivityCache.ts** - Caching layer for activity data

Shared components used by TimelineV2:
- **TimelineActivityDetails.tsx** - Detailed view of a selected activity (used by TimelineV2)
- **utils.tsx** - Utility functions for formatting and processing activities
- **types.ts** - Shared type definitions

### Timeline V1 (deprecated)

The old implementation has been removed. The following files were deleted:
- `index.tsx` (old main component)
- `TimelineActivityList.tsx`
- `TimelineFilter.tsx`
- `timeline.styles.ts`

## Data Flow (TimelineV2)

```
TimelineV2/index.tsx (Main Component)
├── TimelineV2DailyStats (Summary Statistics & Date Navigation)
├── TimelineV2ActivityList (Activity Display & Pagination)
├── TimelineV2Heatmap (Activity Heatmap)
├── TimelineActivityDetails (Activity Details & Actions)
└── Edit Forms (SleepForm, FeedForm, DiaperForm, etc.)
```

## Features

- **Date Selection**: Navigate between days to view activities for specific dates
- **Activity Filtering**: Filter activities by type (sleep, feed, diaper, bath, note)
- **Daily Statistics**: View summary statistics for the selected day with trend indicators
- **Activity List**: Scrollable list of activities with visual indicators
- **Heatmap**: Visual overview of activity patterns
- **Pull-to-Refresh**: On the log-entry page, a downward drag refreshes the day's logs
- **Pagination**: Control how many activities to display per page
- **Activity Details**: View detailed information about selected activities
- **Edit & Delete**: Modify or remove activities as needed
- **Photo Support**: View and manage photos attached to activities
- **Calendar Events**: Optional merge of calendar events into the timeline

## How to Use

### Basic Usage

```tsx
import TimelineV2 from '@/src/components/Timeline/TimelineV2';

const MyComponent = () => {
  const handleActivityDeleted = () => {
    // Handle refresh or update logic
  };

  return (
    <TimelineV2
      babyId="your-baby-id"
      onActivityDeleted={handleActivityDeleted}
    />
  );
};
```

## API Integration

The Timeline component integrates with the following API endpoints:

- `/api/timeline` - Fetch activities for a specific date
- `/api/settings` - Fetch user settings
- `/api/sleep-log` - Manage sleep activities
- `/api/feed-log` - Manage feeding activities
- `/api/diaper-log` - Manage diaper change activities
- `/api/note` - Manage notes
- `/api/bath-log` - Manage bath activities
- `/api/calendar-event` - Manage calendar events
